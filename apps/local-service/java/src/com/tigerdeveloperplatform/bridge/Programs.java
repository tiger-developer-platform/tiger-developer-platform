package com.tigerdeveloperplatform.bridge;

import com.ibm.as400.access.AS400;
import com.ibm.as400.access.AS400Message;
import com.ibm.as400.access.AS400SecurityException;
import com.ibm.as400.access.CommandCall;
import com.ibm.as400.access.Job;
import com.ibm.as400.access.JobLog;
import com.ibm.as400.access.ObjectDoesNotExistException;
import com.ibm.as400.access.ProgramCall;
import com.ibm.as400.access.ProgramParameter;
import com.ibm.as400.access.QSYSObjectPathName;
import com.ibm.as400.access.QueuedMessage;
import com.ibm.as400.access.SecureAS400;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Calls IBM i programs described by PCML, each over a connection of its own.
 *
 * A call that fails is an answer too: it says at which stage it stopped, with
 * the messages of the system and the log of the job the program ran in.
 */
final class Programs {
    private static final int MAX_LOG = 500;
    private static final int CHECK_SECONDS = 20;

    private static final Map<String, Call> CALLS = new ConcurrentHashMap<>();

    private Programs() {}

    @SuppressWarnings("unchecked")
    static Object dispatch(String op, Map<String, Object> request) throws Exception {
        switch (op) {
            case "programParse": {
                List<Object> programs = new ArrayList<>();
                for (Pcml.Program program : Pcml.parse(String.valueOf(request.get("pcml")))) programs.add(Pcml.describe(program));
                return single("programs", programs);
            }
            case "programCall":
                return call(request);
            case "programCancel": {
                Call call = CALLS.get(String.valueOf(request.get("callId")));
                if (call != null) call.answer.complete(call.result("cancelled", "The call was stopped. The program may still be running on the system."));
                return single("cancelled", call != null);
            }
            case "programBytes": {
                // Without a system: what a call would send, and how given answer bytes are read.
                Pcml.Program program = find(Pcml.parse(String.valueOf(request.get("pcml"))), request);
                int ccsid = ((Number) request.get("ccsid")).intValue();
                Pcml.Encoder encoder = new Pcml.Encoder(ccsid);
                List<byte[]> inputs = encoder.encode(program, (Map<String, Object>) request.get("values"));
                Map<String, Object> result = new LinkedHashMap<>();
                List<Object> sent = new ArrayList<>();
                List<Object> reserved = new ArrayList<>();
                for (int i = 0; i < inputs.size(); i++) {
                    sent.add(inputs.get(i) == null ? null : Pcml.hex(inputs.get(i)));
                    Pcml.Node node = program.root.children.get(i);
                    reserved.add(node.has("output") ? encoder.outputLength(node) : null);
                }
                result.put("inputs", sent);
                result.put("reserved", reserved);
                result.put("errors", errors(encoder));
                if (request.get("answers") instanceof List) {
                    List<byte[]> answers = new ArrayList<>();
                    for (Object hex : (List<Object>) request.get("answers")) answers.add(hex == null ? null : bytes(String.valueOf(hex)));
                    result.put("read", new Pcml.Decoder(ccsid, encoder.numbers).decode(program, answers));
                }
                return result;
            }
            default:
                throw new IllegalArgumentException("Unknown operation: " + op);
        }
    }

    private static Map<String, Object> single(String key, Object value) {
        Map<String, Object> result = new LinkedHashMap<>();
        result.put(key, value);
        return result;
    }

    private static byte[] bytes(String hex) {
        byte[] bytes = new byte[hex.length() / 2];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        return bytes;
    }

    private static List<Object> errors(Pcml.Encoder encoder) {
        List<Object> list = new ArrayList<>();
        for (Pcml.ValueError error : encoder.errors) list.add(error.toJson());
        return list;
    }

    private static Pcml.Program find(List<Pcml.Program> programs, Map<String, Object> request) {
        for (Pcml.Program program : programs) if (program.name.equals(request.get("name"))) return program;
        throw new IllegalArgumentException("The PCML has no program named " + request.get("name") + ".");
    }

    private static Map<String, Object> call(Map<String, Object> request) throws Exception {
        Call call = new Call(request);
        // What is wrong with the values is known without the system, except for its characters.
        Pcml.Encoder check = new Pcml.Encoder(0);
        check.encode(call.program, call.values);
        if (!check.errors.isEmpty()) return call.invalid(check);

        String id = String.valueOf(request.get("callId"));
        int timeout = ((Number) request.get("timeoutSeconds")).intValue();
        if (CALLS.putIfAbsent(id, call) != null) throw new IllegalStateException("This call is already running.");
        start("tiger-program", call);
        try {
            return call.answer.get(timeout, TimeUnit.SECONDS);
        } catch (TimeoutException slow) {
            return call.timedOut(timeout);
        } catch (ExecutionException failure) {
            throw failure.getCause() instanceof Exception ? (Exception) failure.getCause() : failure;
        } finally {
            CALLS.remove(id);
            // Closing waits for the connection, which a running program keeps busy.
            start("tiger-program-close", call::close);
        }
    }

    private static void start(String name, Runnable work) {
        Thread thread = new Thread(work, name);
        thread.setDaemon(true);
        thread.start();
    }

    private static final class Call implements Runnable {
        final CompletableFuture<Map<String, Object>> answer = new CompletableFuture<>();
        final Pcml.Program program;
        final Map<String, Object> values;
        private final Map<String, Object> request;
        private volatile AS400 system;
        private volatile Job job;
        private volatile boolean running;
        private volatile long startedAt;
        private volatile long durationMs;
        private volatile Set<String> logged = Collections.emptySet();
        private volatile int ccsid;
        private volatile List<String> libraries;

        @SuppressWarnings("unchecked")
        Call(Map<String, Object> request) throws Exception {
            this.request = request;
            this.program = find(Pcml.parse(String.valueOf(request.get("pcml"))), request);
            this.values = request.get("values") instanceof Map ? (Map<String, Object>) request.get("values") : new LinkedHashMap<>();
        }

        @Override
        public void run() {
            try {
                answer.complete(work());
            } catch (Throwable error) {
                answer.completeExceptionally(error);
            }
        }

        private AS400 connect() throws Exception {
            String host = String.valueOf(request.get("host"));
            String user = String.valueOf(request.get("user"));
            char[] password = String.valueOf(request.get("password")).toCharArray();
            AS400 created = Boolean.TRUE.equals(request.get("secure"))
                ? new SecureAS400(host, user, password)
                : new AS400(host, user, password);
            Arrays.fill(password, '\0');
            // Never show jt400's sign-on dialogs.
            created.setGuiAvailable(false);
            return created;
        }

        private Map<String, Object> work() throws Exception {
            try {
                system = connect();
                system.connectService(AS400.COMMAND);
                int chosen = request.get("ccsid") instanceof Number ? ((Number) request.get("ccsid")).intValue() : 0;
                ccsid = chosen > 0 ? chosen : system.getCcsid();
            } catch (Exception error) {
                return result("connect", text(error));
            }

            Pcml.Encoder encoder = new Pcml.Encoder(ccsid);
            List<byte[]> inputs = encoder.encode(program, values);
            if (!encoder.errors.isEmpty()) return invalid(encoder);

            CommandCall command = new CommandCall(system);
            List<?> wanted = request.get("libraries") instanceof List ? (List<?>) request.get("libraries") : new ArrayList<>();
            if (!wanted.isEmpty()) {
                StringBuilder names = new StringBuilder();
                for (Object name : wanted) names.append(names.length() > 0 ? " " : "").append(name);
                boolean changed;
                try {
                    changed = command.run("CHGLIBL LIBL(" + names + ")");
                } catch (Exception error) {
                    return result("libraries", text(error));
                }
                if (!changed) {
                    Map<String, Object> result = result("libraries", "The library list could not be set.");
                    result.put("messages", messages(command.getMessageList()));
                    return result;
                }
            }

            String logError = null;
            try {
                job = command.getServerJob();
                logged = keys(log(system, job));
            } catch (Exception error) {
                logError = text(error);
            }
            try {
                if (job != null) libraries = Arrays.asList(job.getUserLibraryList());
            } catch (Exception unknown) {
                // Only shown for information.
            }

            List<Pcml.Node> nodes = program.root.children;
            ProgramParameter[] parameters = new ProgramParameter[nodes.size()];
            for (int i = 0; i < parameters.length; i++) {
                byte[] input = inputs.get(i);
                int output = nodes.get(i).has("output") ? encoder.outputLength(nodes.get(i)) : 0;
                parameters[i] = input == null ? new ProgramParameter(output)
                    : output == 0 ? new ProgramParameter(input)
                    : new ProgramParameter(input, output);
            }

            String library = String.valueOf(request.get("library")).replaceAll("^\\*(.+)$", "%$1%");
            ProgramCall call = new ProgramCall(
                system,
                new QSYSObjectPathName(library, String.valueOf(request.get("program")), "PGM").getPath(),
                parameters);
            call.setMessageOption(AS400Message.MESSAGE_OPTION_ALL);

            String error = null;
            boolean done = false;
            if (answer.isDone()) return result("cancelled", "The call was stopped.");
            startedAt = System.nanoTime();
            running = true;
            try {
                done = call.run();
                if (!done) error = "The program ended with an error.";
            } catch (ObjectDoesNotExistException missing) {
                error = "The program " + request.get("library") + "/" + request.get("program") + " was not found. " + text(missing);
            } catch (Exception failure) {
                error = text(failure);
            }
            durationMs = (System.nanoTime() - startedAt) / 1_000_000;
            running = false;

            Map<String, Object> result = result(done ? "done" : "program", error);
            result.put("messages", messages(call.getMessageList()));
            putLog(result, system, logError);
            if (done) {
                List<byte[]> answers = new ArrayList<>();
                for (ProgramParameter parameter : parameters) answers.add(parameter.getOutputData());
                result.putAll(new Pcml.Decoder(ccsid, encoder.numbers).decode(program, answers));
            }
            return result;
        }

        Map<String, Object> invalid(Pcml.Encoder encoder) {
            Map<String, Object> result = result("values", "Some values do not fit their parameter.");
            result.put("valueErrors", errors(encoder));
            return result;
        }

        Map<String, Object> result(String stage, String error) {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("stage", stage);
            result.put("error", error);
            result.put("valueErrors", new ArrayList<>());
            result.put("messages", new ArrayList<>());
            result.put("jobLog", new ArrayList<>());
            result.put("jobLogError", null);
            result.put("job", job == null ? null : job.getNumber() + "/" + job.getUser() + "/" + job.getName());
            result.put("jobStatus", null);
            result.put("libraries", libraries);
            result.put("ccsid", ccsid == 0 ? null : ccsid);
            result.put("durationMs", running ? (System.nanoTime() - startedAt) / 1_000_000 : durationMs);
            result.put("outputs", new ArrayList<>());
            result.put("badValues", 0);
            result.put("unwrittenRows", 0);
            result.put("cut", false);
            return result;
        }

        /** The job is still busy, so a second connection looks at what it waits for. */
        Map<String, Object> timedOut(int seconds) {
            Map<String, Object> result = result("timeout", running
                ? "The program did not finish within " + seconds + " seconds. It may still be running on the system."
                : "The call was not ready within " + seconds + " seconds.");
            if (!running || job == null) return result;

            CompletableFuture<Map<String, Object>> look = new CompletableFuture<>();
            start("tiger-program-check", () -> {
                Map<String, Object> found = new LinkedHashMap<>();
                AS400 second = null;
                try {
                    second = connect();
                    Job busy = new Job(second, job.getName(), job.getUser(), job.getNumber());
                    try {
                        found.put("jobStatus", String.valueOf(busy.getValue(Job.ACTIVE_JOB_STATUS)).trim());
                    } catch (Exception unknown) {
                        // The log may still say it.
                    }
                    found.put("jobLog", entries(log(second, busy)));
                } catch (Exception error) {
                    found.put("jobLogError", text(error));
                } finally {
                    look.complete(found);
                    if (second != null) second.disconnectAllServices();
                }
            });
            try {
                result.putAll(look.get(CHECK_SECONDS, TimeUnit.SECONDS));
            } catch (Exception late) {
                result.put("jobLogError", "The job log could not be read in time.");
            }
            return result;
        }

        private void putLog(Map<String, Object> result, AS400 from, String earlierError) {
            if (job == null) {
                result.put("jobLogError", earlierError);
                return;
            }
            try {
                result.put("jobLog", entries(log(from, job)));
            } catch (Exception error) {
                result.put("jobLogError", text(error));
            }
        }

        /** The entries written since the call began. */
        private List<Object> entries(List<QueuedMessage> messages) {
            List<Object> entries = new ArrayList<>();
            for (QueuedMessage message : messages) if (!logged.contains(key(message))) entries.add(entry(message));
            return entries;
        }

        void close() {
            AS400 open = system;
            if (open != null) open.disconnectAllServices();
        }
    }

    // ---------------------------------------------------------------- messages

    /** The newest entries of a job log, oldest first. */
    private static List<QueuedMessage> log(AS400 system, Job job) throws Exception {
        JobLog log = new JobLog(system, job.getName(), job.getUser(), job.getNumber());
        try {
            log.setListDirection(false);
            for (int attribute : new int[] {
                JobLog.MESSAGE_WITH_REPLACEMENT_DATA,
                JobLog.MESSAGE_HELP_WITH_REPLACEMENT_DATA,
                JobLog.SENDING_PROGRAM_NAME,
                JobLog.SENDING_MODULE_NAME,
                JobLog.SENDING_PROCEDURE_NAME,
                JobLog.SENDING_STATEMENT_NUMBERS,
                JobLog.RECEIVING_PROGRAM_NAME,
                JobLog.RECEIVING_PROCEDURE_NAME,
                JobLog.RECEIVING_STATEMENT_NUMBERS,
            }) log.addAttributeToRetrieve(attribute);
            QueuedMessage[] newest = log.getMessages(0, MAX_LOG);
            List<QueuedMessage> messages = new ArrayList<>(Arrays.asList(newest == null ? new QueuedMessage[0] : newest));
            Collections.reverse(messages);
            return messages;
        } finally {
            try {
                log.close();
            } catch (Exception ignored) {
                // The list ends with the job.
            }
        }
    }

    private static Set<String> keys(List<QueuedMessage> messages) {
        Set<String> keys = new HashSet<>();
        for (QueuedMessage message : messages) keys.add(key(message));
        return keys;
    }

    private static String key(QueuedMessage message) {
        byte[] key = message.getKey();
        return key == null ? "" : Pcml.hex(key);
    }

    private static List<Object> messages(AS400Message[] messages) {
        List<Object> list = new ArrayList<>();
        if (messages == null) return list;
        for (AS400Message message : messages) {
            if (message.getHelp() == null) {
                try {
                    message.load();
                } catch (Exception unknown) {
                    // The text alone is shown.
                }
            }
            list.add(entry(message));
        }
        return list;
    }

    private static Map<String, Object> entry(AS400Message message) {
        Map<String, Object> entry = new LinkedHashMap<>();
        entry.put("id", clean(message.getID()));
        entry.put("type", typeName(message.getType()));
        entry.put("severity", message.getSeverity());
        entry.put("text", clean(message.getText()));
        entry.put("help", help(message.getHelp()));
        entry.put("time", message.getDate() == null ? null : message.getDate().toInstant().toString());
        entry.put("from", null);
        entry.put("to", null);
        if (message instanceof QueuedMessage) {
            QueuedMessage queued = (QueuedMessage) message;
            String sender = clean(queued.getSendingProgramName());
            entry.put("from", place(sender != null ? sender : clean(queued.getFromProgram()),
                queued.getSendingProcedureName(), queued.getSendingStatementNumbers()));
            entry.put("to", place(clean(queued.getReceivingProgramName()),
                queued.getReceivingProcedureName(), queued.getReceiverStatementNumbers()));
        }
        return entry;
    }

    /** "CTBW001J, procedure READROWS, statement 4200". */
    private static String place(String program, String procedure, String[] statements) {
        if (program == null) return null;
        StringBuilder text = new StringBuilder(program);
        String name = clean(procedure);
        if (name != null && !name.equals(program)) text.append(", procedure ").append(name);
        List<String> numbers = new ArrayList<>();
        if (statements != null) for (String statement : statements) if (clean(statement) != null) numbers.add(clean(statement));
        if (!numbers.isEmpty()) text.append(", statement ").append(String.join(", ", numbers));
        return text.toString();
    }

    private static String typeName(int type) {
        switch (type) {
            case AS400Message.COMPLETION: return "completion";
            case AS400Message.DIAGNOSTIC: return "diagnostic";
            case AS400Message.INQUIRY: return "inquiry";
            case AS400Message.REQUEST:
            case AS400Message.REQUEST_WITH_PROMPTING: return "command";
            case AS400Message.NOTIFY:
            case AS400Message.NOTIFY_NOT_HANDLED: return "notify";
            case AS400Message.ESCAPE:
            case AS400Message.ESCAPE_NOT_HANDLED: return "escape";
            default: return "information";
        }
    }

    /** Message help has format marks: &N starts a line, &P a paragraph, &B an indented line. */
    private static String help(String text) {
        String cleaned = clean(text);
        return cleaned == null ? null : clean(cleaned.replaceAll("\\s*&[NPB]\\s+", "\n"));
    }

    private static String clean(String text) {
        if (text == null) return null;
        String trimmed = text.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String text(Throwable error) {
        String message = error.getMessage() != null ? error.getMessage() : error.getClass().getSimpleName();
        if (error instanceof java.net.UnknownHostException) message = "The host was not found: " + message;
        return error instanceof AS400SecurityException
            ? message + " (return code " + ((AS400SecurityException) error).getReturnCode() + ")"
            : message;
    }
}
