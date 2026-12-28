package com.tigerdeveloperplatform.bridge;

import java.io.Reader;
import java.io.StringReader;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.sql.BatchUpdateException;
import java.sql.Blob;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.sql.Types;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Reading and writing many rows, for data migrations. A session is a dedicated
 * connection that reads with one cursor at a time, or writes batches that are
 * committed one by one.
 *
 * Rows are arrays. Numbers with many digits and all dates are text, bytes are
 * {"b": "base64"}, so that nothing is rounded or moved between time zones.
 */
final class Bulk {
    private static final Map<String, Session> SESSIONS = new ConcurrentHashMap<>();
    private static final AtomicLong IDS = new AtomicLong();
    private static final long MAX_EXACT = 1L << 53;

    private Bulk() {}

    private static final class Session {
        final JdbcBridge.DataSource source;
        final Connection connection;
        volatile Statement reading;
        ResultSet rows;
        String writeSql;
        PreparedStatement writing;

        Session(JdbcBridge.DataSource source, Connection connection) {
            this.source = source;
            this.connection = connection;
        }

        void closeCursor() {
            Statement statement = reading;
            reading = null;
            rows = null;
            if (statement != null) {
                try { statement.close(); } catch (SQLException ignored) { /* while closing */ }
            }
        }
    }

    private static Session session(Map<String, Object> request) {
        Session session = SESSIONS.get(String.valueOf(request.get("session")));
        if (session == null) throw new IllegalStateException("The migration's connection is closed.");
        return session;
    }

    static Object dispatch(String op, Map<String, Object> request) throws Exception {
        switch (op) {
            case "bulkOpen": return open(request);
            case "bulkRead": return read(request);
            case "bulkFetch": return fetch(request);
            case "bulkWrite": return write(request);
            case "bulkIsolation": {
                isolation(session(request).connection, String.valueOf(request.get("isolation")));
                return new LinkedHashMap<String, Object>();
            }
            case "bulkCancel": {
                Session session = SESSIONS.get(String.valueOf(request.get("session")));
                Statement statement = session == null ? null : session.reading;
                if (statement != null) statement.cancel();
                return new LinkedHashMap<String, Object>();
            }
            case "bulkClose": {
                Session session = SESSIONS.remove(String.valueOf(request.get("session")));
                if (session != null) {
                    // Not returned to the pool: its isolation and read-only mode were changed.
                    try { session.connection.rollback(); } catch (SQLException ignored) { /* auto-commit */ }
                    session.closeCursor();
                    session.source.release(session.connection, true);
                }
                return new LinkedHashMap<String, Object>();
            }
            default:
                throw new IllegalArgumentException("Unknown operation: " + op);
        }
    }

    /** "none": no locks and no transactions (IBM i *NONE); every statement is saved at once. */
    private static void isolation(Connection connection, String isolation) throws SQLException {
        if ("none".equals(isolation)) {
            connection.setAutoCommit(true);
            connection.setTransactionIsolation(Connection.TRANSACTION_NONE);
            return;
        }
        if ("uncommitted".equals(isolation)) connection.setTransactionIsolation(Connection.TRANSACTION_READ_UNCOMMITTED);
        connection.setAutoCommit(false);
    }

    private static Object open(Map<String, Object> request) throws Exception {
        JdbcBridge.DataSource source = JdbcBridge.source(request);
        Connection connection = source.acquire();
        try {
            isolation(connection, String.valueOf(request.get("isolation")));
            if (Boolean.TRUE.equals(request.get("readOnly"))) {
                try { connection.setReadOnly(true); } catch (SQLException ignored) { /* only a hint */ }
            }
        } catch (SQLException | RuntimeException error) {
            source.release(connection, true);
            throw error;
        }
        String id = "b" + IDS.incrementAndGet();
        SESSIONS.put(id, new Session(source, connection));
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("session", id);
        return result;
    }

    private static Object read(Map<String, Object> request) throws Exception {
        Session session = session(request);
        session.closeCursor();
        Statement statement = session.connection.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY);
        session.reading = statement;
        try {
            statement.setFetchSize(JdbcBridge.intValue(request.get("fetchSize"), 1000));
        } catch (SQLException ignored) {
            // The driver chooses the size.
        }
        session.rows = statement.executeQuery(String.valueOf(request.get("sql")));
        return new LinkedHashMap<String, Object>();
    }

    private static Object fetch(Map<String, Object> request) throws Exception {
        Session session = session(request);
        ResultSet resultSet = session.rows;
        if (resultSet == null) throw new IllegalStateException("Nothing is being read.");
        int maxRows = JdbcBridge.intValue(request.get("maxRows"), 1000);
        long maxBytes = JdbcBridge.intValue(request.get("maxBytes"), 4_000_000);
        ResultSetMetaData meta = resultSet.getMetaData();
        int count = meta.getColumnCount();
        int[] types = new int[count];
        for (int i = 0; i < count; i++) types[i] = meta.getColumnType(i + 1);

        List<Object> rows = new ArrayList<>();
        long[] bytes = {0};
        boolean done = false;
        while (rows.size() < maxRows && bytes[0] < maxBytes) {
            if (!resultSet.next()) { done = true; break; }
            List<Object> row = new ArrayList<>(count);
            for (int i = 1; i <= count; i++) row.add(value(resultSet, i, types[i - 1], bytes));
            rows.add(row);
        }
        if (done) {
            session.closeCursor();
            // Ends the read transaction, so that nothing stays locked between two reads.
            if (!session.connection.getAutoCommit()) session.connection.commit();
        }
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("rows", rows);
        result.put("done", done);
        return result;
    }

    private static Object value(ResultSet resultSet, int column, int type, long[] bytes) throws SQLException {
        Object value;
        switch (type) {
            case Types.LONGVARCHAR:
            case Types.LONGNVARCHAR:
                value = resultSet.getString(column);
                break;
            case Types.TIMESTAMP:
                // Oracle returns its own class from getObject.
                value = resultSet.getTimestamp(column);
                break;
            default:
                value = resultSet.getObject(column);
        }
        if (value == null) return null;
        Object result = plain(value);
        bytes[0] += result instanceof String ? ((String) result).length() : 16;
        if (result instanceof Map) bytes[0] += String.valueOf(((Map<?, ?>) result).get("b")).length();
        return result;
    }

    private static Object plain(Object value) throws SQLException {
        if (value instanceof String || value instanceof Boolean || value instanceof Integer || value instanceof Short || value instanceof Byte) return value;
        if (value instanceof Long) return Math.abs((Long) value) < MAX_EXACT ? value : value.toString();
        if (value instanceof BigDecimal) return ((BigDecimal) value).toPlainString();
        if (value instanceof BigInteger) return value.toString();
        if (value instanceof Double || value instanceof Float) return value.toString();
        if (value instanceof Timestamp) return dateTime(((Timestamp) value).toLocalDateTime());
        if (value instanceof java.sql.Date || value instanceof java.sql.Time) return value.toString();
        if (value instanceof LocalDateTime) return dateTime((LocalDateTime) value);
        if (value instanceof java.util.Date) return dateTime(new Timestamp(((java.util.Date) value).getTime()).toLocalDateTime());
        if (value instanceof byte[]) return binary((byte[]) value);
        if (value instanceof Clob) {
            Clob clob = (Clob) value;
            StringBuilder text = new StringBuilder();
            char[] buffer = new char[8192];
            try (Reader reader = clob.getCharacterStream()) {
                for (int n; (n = reader.read(buffer)) > 0; ) text.append(buffer, 0, n);
            } catch (java.io.IOException error) {
                throw new SQLException("A long text could not be read: " + error.getMessage(), error);
            }
            try { clob.free(); } catch (SQLException | AbstractMethodError ignored) { /* freed with the row */ }
            return text.toString();
        }
        if (value instanceof Blob) {
            Blob blob = (Blob) value;
            byte[] content = blob.getBytes(1, (int) Math.min(blob.length(), Integer.MAX_VALUE - 16));
            try { blob.free(); } catch (SQLException | AbstractMethodError ignored) { /* freed with the row */ }
            return binary(content);
        }
        return value.toString();
    }

    private static String dateTime(LocalDateTime value) {
        String text = value.toString().replace('T', ' ');
        // LocalDateTime leaves out ":00" seconds.
        return value.getSecond() == 0 && value.getNano() == 0 ? text + ":00" : text;
    }

    private static Map<String, Object> binary(byte[] content) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("b", Base64.getEncoder().encodeToString(content));
        return result;
    }

    /** Runs the statement for every row and commits. A failed batch is rolled back, unless there are no transactions. */
    @SuppressWarnings("unchecked")
    private static Object write(Map<String, Object> request) throws Exception {
        Session session = session(request);
        String sql = String.valueOf(request.get("sql"));
        List<String> kinds = JdbcBridge.stringList(request.get("kinds"));
        List<Object> rows = (List<Object>) request.get("rows");
        Map<String, Object> result = new LinkedHashMap<>();

        try {
            if (!sql.equals(session.writeSql)) {
                if (session.writing != null) session.writing.close();
                session.writing = session.connection.prepareStatement(sql);
                session.writeSql = sql;
            }
            PreparedStatement statement = session.writing;
            statement.clearBatch();
            for (Object item : rows) {
                List<Object> row = (List<Object>) item;
                for (int i = 0; i < row.size(); i++) bind(statement, i + 1, kinds.get(i), row.get(i));
                statement.addBatch();
            }
            long affected = 0;
            for (int count : statement.executeBatch()) affected += count >= 0 ? count : 1;
            if (!session.connection.getAutoCommit()) session.connection.commit();
            result.put("affected", affected);
            return result;
        } catch (SQLException error) {
            boolean transaction = true;
            try {
                transaction = !session.connection.getAutoCommit();
                if (transaction) session.connection.rollback();
            } catch (SQLException ignored) {
                // The connection is lost; the error below tells.
            }
            SQLException cause = error;
            // The batch's own message only says that a row failed.
            if (error instanceof BatchUpdateException && error.getNextException() != null) cause = error.getNextException();
            if (!transaction && error instanceof BatchUpdateException) {
                int saved = 0;
                for (int count : ((BatchUpdateException) error).getUpdateCounts()) {
                    if (count == Statement.EXECUTE_FAILED) break;
                    saved++;
                }
                result.put("saved", saved);
                result.put("error", cause.getMessage());
                return result;
            }
            throw cause;
        }
    }

    private static void bind(PreparedStatement statement, int index, String kind, Object value) throws SQLException {
        String text = value == null ? null : value instanceof BigDecimal ? ((BigDecimal) value).toPlainString() : String.valueOf(value);
        try {
            switch (kind) {
                case "integer":
                case "decimal":
                    if (text == null) statement.setNull(index, Types.DECIMAL);
                    else statement.setBigDecimal(index, new BigDecimal(text));
                    break;
                case "float":
                    if (text == null) statement.setNull(index, Types.DOUBLE);
                    else statement.setDouble(index, Double.parseDouble(text));
                    break;
                case "boolean":
                    if (text == null) statement.setNull(index, Types.BOOLEAN);
                    else statement.setBoolean(index, Boolean.parseBoolean(text));
                    break;
                case "date":
                    if (text == null) statement.setNull(index, Types.DATE);
                    else statement.setDate(index, java.sql.Date.valueOf(text));
                    break;
                case "time":
                    if (text == null) statement.setNull(index, Types.TIME);
                    else statement.setTime(index, java.sql.Time.valueOf(text.length() > 8 ? text.substring(0, 8) : text));
                    break;
                case "timestamp":
                    if (text == null) statement.setNull(index, Types.TIMESTAMP);
                    else statement.setTimestamp(index, Timestamp.valueOf(text));
                    break;
                case "timestamptz":
                    if (text == null) statement.setNull(index, Types.TIMESTAMP_WITH_TIMEZONE);
                    else statement.setObject(index, OffsetDateTime.parse(text.replaceFirst(" ", "T")));
                    break;
                case "binary":
                    if (value == null) statement.setNull(index, Types.VARBINARY);
                    else statement.setBytes(index, Base64.getDecoder().decode(String.valueOf(((Map<?, ?>) value).get("b"))));
                    break;
                case "text":
                    if (text == null) statement.setNull(index, Types.CLOB);
                    else if (text.length() > 30_000) statement.setCharacterStream(index, new StringReader(text), text.length());
                    else statement.setString(index, text);
                    break;
                case "other":
                    if (text == null) statement.setNull(index, Types.OTHER);
                    else statement.setObject(index, text, Types.OTHER);
                    break;
                default:
                    if (text == null) statement.setNull(index, Types.VARCHAR);
                    else statement.setString(index, text);
            }
        } catch (IllegalArgumentException | java.time.DateTimeException error) {
            throw new SQLException("\"" + (text != null && text.length() > 60 ? text.substring(0, 60) + "…" : text) + "\" is not a valid " + kind + " value.", "22018");
        }
    }
}
