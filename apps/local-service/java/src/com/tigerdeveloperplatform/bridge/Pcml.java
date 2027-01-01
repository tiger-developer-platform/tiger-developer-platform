package com.tigerdeveloperplatform.bridge;

import com.ibm.as400.access.AS400PackedDecimal;
import com.ibm.as400.access.AS400Text;
import com.ibm.as400.access.AS400ZonedDecimal;
import java.io.ByteArrayOutputStream;
import java.io.StringReader;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import javax.xml.parsers.DocumentBuilder;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.xml.sax.InputSource;
import org.xml.sax.SAXParseException;

/**
 * Programs described by PCML: their parameters, the bytes sent to them and what
 * their answer contains.
 *
 * jt400 has its own reader (ProgramCallDocument), but it stops at the first
 * value it cannot convert and does not say where the value is. Here such a
 * value is reported with its place and its bytes, and the others are still read.
 */
final class Pcml {
    private static final int MAX_NODES = 5_000;
    private static final int MAX_BYTES = 16_000_000;
    private static final int MAX_CELLS = 400_000;
    private static final int MAX_COLUMNS = 1_000;
    /** Bytes shown of a value that cannot be read. */
    private static final int MAX_HEX = 64;

    /** Attributes that change the layout and are not supported. */
    private static final String[] UNSUPPORTED = {"offset", "offsetfrom", "boundary", "minvrm", "maxvrm"};

    private Pcml() {}

    static final class Node {
        String name;
        String type;
        /** input, output or inputoutput. */
        String usage;
        int length;
        String lengthRef;
        int precision;
        int count = 1;
        String countRef;
        boolean array;
        int outputSize;
        String init;
        int ccsid;
        boolean twoByte;
        Node parent;
        Node lengthNode;
        Node countNode;
        final List<Node> children = new ArrayList<>();

        boolean isStruct() { return type.equals("struct"); }
        boolean isNumber() { return type.equals("int") || type.equals("packed") || type.equals("zoned"); }
        boolean isText() { return type.equals("char") || type.equals("date") || type.equals("time") || type.equals("timestamp"); }

        boolean has(String wanted) {
            if (!isStruct()) return usage.equals(wanted) || usage.equals("inputoutput");
            for (Node child : children) if (child.has(wanted)) return true;
            return false;
        }

        boolean varies() {
            if (lengthNode != null || countNode != null) return true;
            for (Node child : children) if (child.varies()) return true;
            return false;
        }

        String label() {
            switch (type) {
                case "packed":
                case "zoned": return type + "(" + length + "," + precision + ")";
                case "struct": return "struct";
                case "float": return length == 4 ? "float" : "double";
                case "int": return (precision % 8 == 0 ? "unsigned int(" : "int(") + length + ")";
                default: return type + "(" + (lengthRef != null ? lengthRef : String.valueOf(length)) + ")";
            }
        }
    }

    static final class Program {
        String name;
        String path;
        /** Its children are the parameters. */
        Node root;
    }

    /** What is wrong with an entered value. */
    static final class ValueError {
        final String path;
        final String message;

        ValueError(String path, String message) {
            this.path = path;
            this.message = message;
        }

        Map<String, Object> toJson() {
            Map<String, Object> json = new LinkedHashMap<>();
            json.put("path", path);
            json.put("message", message);
            return json;
        }
    }

    // ------------------------------------------------------------- reading PCML

    static List<Program> parse(String text) throws Exception {
        // Pasted text may start with a byte order mark or blank lines, which XML does not allow.
        String source = text.startsWith("\uFEFF") ? text.substring(1) : text;
        source = source.trim();
        if (source.isEmpty()) throw new IllegalArgumentException("The PCML is empty.");

        Element root;
        try {
            root = document(source).getDocumentElement();
        } catch (SAXParseException error) {
            throw new IllegalArgumentException("The PCML is not valid XML (line " + error.getLineNumber() + "): " + error.getMessage());
        }
        if (!root.getTagName().equals("pcml")) {
            throw new IllegalArgumentException("This is not PCML: the first element is <" + root.getTagName() + ">, not <pcml>.");
        }

        Map<String, Element> structs = new LinkedHashMap<>();
        for (Element element : children(root)) {
            if (element.getTagName().equals("struct")) structs.put(element.getAttribute("name"), element);
        }

        List<Program> programs = new ArrayList<>();
        for (Element element : children(root)) {
            if (!element.getTagName().equals("program")) continue;
            Program program = new Program();
            program.name = element.getAttribute("name");
            program.path = element.getAttribute("path");
            if (element.hasAttribute("entrypoint") || program.path.toUpperCase().endsWith(".SRVPGM")) {
                throw new IllegalArgumentException(program.name + " is in a service program. Only programs (*PGM) can be called.");
            }
            program.root = new Node();
            program.root.name = program.name;
            program.root.type = "struct";
            program.root.usage = "inputoutput";
            read(element, program.root, structs, new HashSet<>(), new int[1]);
            resolve(program.root);
            programs.add(program);
        }
        if (programs.isEmpty()) throw new IllegalArgumentException("The PCML has no <program>.");
        return programs;
    }

    private static Document document(String source) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        // Nothing outside the text is read.
        factory.setFeature("http://javax.xml.XMLConstants/feature/secure-processing", true);
        factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
        factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
        factory.setFeature("http://apache.org/xml/features/nonvalidating/load-external-dtd", false);
        factory.setXIncludeAware(false);
        DocumentBuilder builder = factory.newDocumentBuilder();
        // The default handler writes to stderr.
        builder.setErrorHandler(null);
        return builder.parse(new InputSource(new StringReader(source)));
    }

    private static List<Element> children(Element parent) {
        List<Element> found = new ArrayList<>();
        for (org.w3c.dom.Node node = parent.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (node instanceof Element) found.add((Element) node);
        }
        return found;
    }

    private static void read(Element from, Node into, Map<String, Element> structs, Set<String> open, int[] total) {
        Set<String> names = new HashSet<>();
        for (Element element : children(from)) {
            String tag = element.getTagName();
            if (!tag.equals("data") && !tag.equals("struct")) {
                throw new IllegalArgumentException("<" + tag + "> is not expected inside " + into.name + ".");
            }
            if (++total[0] > MAX_NODES) throw new IllegalArgumentException("The PCML has more than " + MAX_NODES + " fields.");

            Node node = new Node();
            node.parent = into;
            String name = element.getAttribute("name");
            if (name.isEmpty()) name = "field" + (into.children.size() + 1);
            node.name = name;
            for (int copy = 2; !names.add(node.name); copy++) node.name = name + "_" + copy;

            for (String attribute : UNSUPPORTED) {
                if (element.hasAttribute(attribute)) {
                    throw new IllegalArgumentException(name + ": the PCML attribute \"" + attribute + "\" is not supported yet.");
                }
            }

            String usage = element.getAttribute("usage");
            node.usage = usage.isEmpty() || usage.equals("inherit") ? into.usage : usage;
            if (!Arrays.asList("input", "output", "inputoutput").contains(node.usage)) {
                throw new IllegalArgumentException(name + ": unknown usage \"" + usage + "\".");
            }
            if (element.hasAttribute("count")) {
                node.array = true;
                node.countRef = reference(element.getAttribute("count"));
                if (node.countRef == null) node.count = number(element, "count", 1);
                if (node.countRef == null && node.count == 1) node.array = false;
            }
            node.outputSize = number(element, "outputsize", 0);
            node.type = tag.equals("struct") ? "struct" : element.getAttribute("type");

            if (node.isStruct()) {
                Element definition = element;
                String struct = tag.equals("struct") ? "" : element.getAttribute("struct");
                if (!struct.isEmpty()) {
                    definition = structs.get(struct);
                    if (definition == null) throw new IllegalArgumentException(name + ": the structure \"" + struct + "\" is not in the PCML.");
                    if (!open.add(struct)) throw new IllegalArgumentException("The structure \"" + struct + "\" contains itself.");
                }
                read(definition, node, structs, open, total);
                open.remove(struct);
            } else {
                readType(element, node);
            }
            into.children.add(node);
        }
    }

    private static void readType(Element element, Node node) {
        String length = element.getAttribute("length");
        if (node.isText() || node.type.equals("byte")) node.lengthRef = reference(length);
        node.length = node.lengthRef == null ? number(element, "length", 0) : 0;
        node.precision = number(element, "precision", 0);
        node.ccsid = element.getAttribute("ccsid").matches("\\d+") ? number(element, "ccsid", 0) : 0;
        node.twoByte = element.getAttribute("chartype").equals("twobyte");
        node.init = element.hasAttribute("init") ? element.getAttribute("init") : null;

        boolean valid;
        switch (node.type) {
            case "char":
            case "byte":
                // No length means that the field is there but empty.
                valid = node.lengthRef != null || !length.isEmpty();
                break;
            case "int":
                if (node.precision == 0) node.precision = node.length * 8 - 1;
                valid = Arrays.asList(1, 2, 4, 8).contains(node.length)
                    && (node.precision == node.length * 8 || node.precision == node.length * 8 - 1);
                break;
            case "packed":
            case "zoned":
                valid = node.length >= 1 && node.length <= 63 && node.precision <= node.length;
                break;
            case "float":
                valid = node.length == 4 || node.length == 8;
                break;
            case "date":
                node.length = dateLength(element.getAttribute("dateformat"));
                valid = true;
                break;
            case "time":
                node.length = 8;
                valid = true;
                break;
            case "timestamp":
                if (node.length == 0) node.length = 26;
                valid = true;
                break;
            default:
                throw new IllegalArgumentException(node.name + ": the type \"" + node.type + "\" is not supported.");
        }
        if (!valid) throw new IllegalArgumentException(node.name + ": the length or precision does not fit the type " + node.type + ".");
    }

    /** Dates are passed as text, as long as their format. */
    private static int dateLength(String format) {
        switch (format.toUpperCase()) {
            case "": case "ISO": case "USA": case "EUR": case "JIS": return 10;
            case "YMD": case "MDY": case "DMY": return 8;
            case "JUL": return 6;
            default: throw new IllegalArgumentException("The date format \"" + format + "\" is not supported yet.");
        }
    }

    private static String reference(String value) {
        return value.isEmpty() || value.matches("\\d+") ? null : value;
    }

    private static int number(Element element, String attribute, int fallback) {
        String value = element.getAttribute(attribute);
        if (value.isEmpty()) return fallback;
        try {
            int number = Integer.parseInt(value);
            if (number >= 0) return number;
        } catch (NumberFormatException invalid) {
            // Reported below.
        }
        throw new IllegalArgumentException(element.getAttribute("name") + ": \"" + value + "\" is not valid for " + attribute + ".");
    }

    /** Finds the fields that hold the length or count of others. */
    private static void resolve(Node node) {
        if (node.lengthRef != null) node.lengthNode = find(node, node.lengthRef);
        if (node.countRef != null) node.countNode = find(node, node.countRef);
        for (Node child : node.children) resolve(child);
    }

    private static Node find(Node from, String name) {
        for (Node scope = from.parent; scope != null; scope = scope.parent) {
            String path = scope.parent == null && name.startsWith(scope.name + ".") ? name.substring(scope.name.length() + 1) : name;
            Node found = scope;
            for (String part : path.split("\\.")) {
                Node next = null;
                for (Node child : found.children) if (child.name.equals(part)) next = child;
                found = next;
                if (found == null) break;
            }
            if (found == null) continue;
            if (!found.isNumber()) throw new IllegalArgumentException(from.name + ": \"" + name + "\" is not a number.");
            for (Node up = found; up != null; up = up.parent) {
                if (up.array) throw new IllegalArgumentException(from.name + ": \"" + name + "\" is inside an array, which is not supported yet.");
            }
            return found;
        }
        throw new IllegalArgumentException(from.name + ": \"" + name + "\" is not in the PCML.");
    }

    static Map<String, Object> describe(Program program) {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("name", program.name);
        java.util.regex.Matcher path = java.util.regex.Pattern
            .compile("^/QSYS\\.LIB/(?:([^/]+)\\.LIB/)?([^/]+)\\.PGM$", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(program.path);
        boolean known = path.matches();
        String library = known ? path.group(1) : "*LIBL";
        if (library == null) library = "QSYS";
        json.put("library", library.replaceAll("^%(.+)%$", "*$1"));
        json.put("program", known ? path.group(2) : program.name);
        List<Object> parameters = new ArrayList<>();
        for (Node node : program.root.children) parameters.add(describe(node));
        json.put("parameters", parameters);
        return json;
    }

    private static Map<String, Object> describe(Node node) {
        Map<String, Object> json = new LinkedHashMap<>();
        json.put("name", node.name);
        json.put("type", node.type);
        json.put("label", node.label());
        json.put("input", node.has("input"));
        json.put("output", node.has("output"));
        json.put("count", node.array && node.countRef == null ? node.count : null);
        json.put("countFrom", node.countRef);
        json.put("init", node.init);
        if (node.isStruct()) {
            List<Object> children = new ArrayList<>();
            for (Node child : node.children) children.add(describe(child));
            json.put("children", children);
        }
        return json;
    }

    // ----------------------------------------------------------------- to bytes

    /** The bytes of the parameters, and what is wrong with the values. */
    static final class Encoder {
        final List<ValueError> errors = new ArrayList<>();
        /** Values of the fields that hold a length or count. */
        final Map<Node, BigDecimal> numbers = new IdentityHashMap<>();
        /** 0: not known yet, so text is only checked for its length. */
        private final int ccsid;

        Encoder(int ccsid) {
            this.ccsid = ccsid;
        }

        /** Input bytes of each parameter; null for one that is only output. */
        List<byte[]> encode(Program program, Map<String, Object> values) {
            collect(program.root, values);
            List<byte[]> result = new ArrayList<>();
            for (Node parameter : program.root.children) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                write(parameter, values.get(parameter.name), parameter.name, bytes);
                result.add(parameter.has("input") ? bytes.toByteArray() : null);
            }
            return result;
        }

        /** Bytes reserved for the answer of a parameter. */
        int outputLength(Node parameter) {
            long size = Math.max(size(parameter, numbers), parameter.outputSize);
            if (size > MAX_BYTES) throw new IllegalArgumentException(parameter.name + " is larger than the 16 MB a program call can pass.");
            return (int) size;
        }

        @SuppressWarnings("unchecked")
        private void collect(Node node, Object value) {
            if (node.array) return;
            if (node.isStruct()) {
                for (Node child : node.children) collect(child, value instanceof Map ? ((Map<String, Object>) value).get(child.name) : null);
            } else if (node.isNumber()) {
                try {
                    numbers.put(node, decimal(text(node, value)));
                } catch (NumberFormatException invalid) {
                    // Reported when the field is written.
                }
            }
        }

        @SuppressWarnings("unchecked")
        private void write(Node node, Object value, String path, ByteArrayOutputStream out) {
            if (!node.array) {
                writeOne(node, value, path, out);
                return;
            }
            List<Object> items = value instanceof List ? (List<Object>) value : new ArrayList<>();
            int count = node.countNode == null ? node.count : countOf(node.countNode, numbers);
            if (items.size() > count) {
                errors.add(new ValueError(path, "Has " + items.size() + " entries, but only " + count + " fit"
                    + (node.countRef != null ? " (from " + node.countRef + ")." : ".")));
            }
            for (int i = 0; i < count; i++) {
                if (out.size() > MAX_BYTES) throw new IllegalArgumentException(path + " is larger than the 16 MB a program call can pass.");
                writeOne(node, i < items.size() ? items.get(i) : null, path + "[" + (i + 1) + "]", out);
            }
        }

        private void writeOne(Node node, Object value, String path, ByteArrayOutputStream out) {
            if (node.isStruct()) {
                Map<?, ?> fields = value instanceof Map ? (Map<?, ?>) value : new LinkedHashMap<>();
                for (Node child : node.children) write(child, fields.get(child.name), path + "." + child.name, out);
                return;
            }
            int length = byteLength(node, numbers);
            byte[] bytes = null;
            try {
                bytes = scalar(node, text(node, value), length);
            } catch (IllegalArgumentException invalid) {
                errors.add(new ValueError(path, invalid.getMessage()));
            }
            byte[] field = bytes != null && bytes.length == length ? bytes : new byte[length];
            out.write(field, 0, field.length);
        }

        /** What was entered, else the PCML's own start value. */
        private static String text(Node node, Object value) {
            String entered = value == null ? "" : String.valueOf(value);
            if (!entered.isEmpty()) return entered;
            return node.init != null ? node.init : "";
        }

        private byte[] scalar(Node node, String value, int length) {
            switch (node.type) {
                case "int": {
                    BigInteger number;
                    try {
                        number = decimal(value).toBigIntegerExact();
                    } catch (ArithmeticException | NumberFormatException invalid) {
                        throw new IllegalArgumentException("\"" + value + "\" is not a whole number.");
                    }
                    boolean unsigned = node.precision == length * 8;
                    BigInteger max = BigInteger.ONE.shiftLeft(unsigned ? length * 8 : length * 8 - 1).subtract(BigInteger.ONE);
                    BigInteger min = unsigned ? BigInteger.ZERO : max.negate().subtract(BigInteger.ONE);
                    if (number.compareTo(min) < 0 || number.compareTo(max) > 0) {
                        throw new IllegalArgumentException("Must be between " + min + " and " + max + ".");
                    }
                    return Arrays.copyOfRange(ByteBuffer.allocate(8).putLong(number.longValue()).array(), 8 - length, 8);
                }
                case "packed":
                case "zoned": {
                    BigDecimal number;
                    try {
                        number = decimal(value);
                        number = number.setScale(node.precision);
                    } catch (ArithmeticException tooExact) {
                        throw new IllegalArgumentException(node.precision == 0
                            ? "Must be a whole number."
                            : "Has more than " + node.precision + " decimals.");
                    } catch (NumberFormatException invalid) {
                        throw new IllegalArgumentException("\"" + value + "\" is not a number (decimals are written with a point).");
                    }
                    if (number.unscaledValue().abs().toString().length() > node.length && number.signum() != 0) {
                        int whole = node.length - node.precision;
                        throw new IllegalArgumentException("Too large: " + node.label() + " holds " + whole + (whole == 1 ? " digit" : " digits")
                            + (node.precision > 0 ? " before the decimal point." : "."));
                    }
                    return node.type.equals("packed")
                        ? new AS400PackedDecimal(node.length, node.precision).toBytes(number)
                        : new AS400ZonedDecimal(node.length, node.precision).toBytes(number);
                }
                case "float": {
                    double number;
                    try {
                        number = decimal(value).doubleValue();
                    } catch (NumberFormatException invalid) {
                        throw new IllegalArgumentException("\"" + value + "\" is not a number (decimals are written with a point).");
                    }
                    return length == 4
                        ? ByteBuffer.allocate(4).putFloat((float) number).array()
                        : ByteBuffer.allocate(8).putDouble(number).array();
                }
                case "byte": {
                    String hex = value.replaceAll("\\s", "");
                    if (!hex.matches("([0-9A-Fa-f]{2})*")) throw new IllegalArgumentException("Write the bytes in hexadecimal, for example 00 1F C1.");
                    if (hex.length() / 2 > length) throw new IllegalArgumentException("Has " + hex.length() / 2 + " bytes, but only " + length + " fit.");
                    byte[] bytes = new byte[length];
                    for (int i = 0; i < hex.length() / 2; i++) bytes[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
                    return bytes;
                }
                default: {
                    int characters = node.twoByte ? length / 2 : length;
                    if (value.length() > characters) {
                        throw new IllegalArgumentException("Has " + value.length() + " characters, but only " + characters + " fit.");
                    }
                    if (ccsid == 0 || length == 0) return new byte[length];
                    AS400Text converter = new AS400Text(length, textCcsid(node, ccsid));
                    byte[] bytes;
                    try {
                        bytes = converter.toBytes(value);
                    } catch (RuntimeException tooLong) {
                        throw new IllegalArgumentException("Does not fit into " + length + " bytes.");
                    }
                    String back = (String) converter.toObject(bytes);
                    for (int i = 0; i < value.length(); i++) {
                        if (i < back.length() && back.charAt(i) == value.charAt(i)) continue;
                        throw new IllegalArgumentException("\"" + value.charAt(i) + "\" does not exist in CCSID " + textCcsid(node, ccsid) + ".");
                    }
                    return bytes;
                }
            }
        }
    }

    private static BigDecimal decimal(String value) {
        return value.trim().isEmpty() ? BigDecimal.ZERO : checked(new BigDecimal(value.trim()));
    }

    /** 1E+999999999 would take all the memory when it is written out. */
    private static BigDecimal checked(BigDecimal value) {
        if (Math.abs((long) value.scale()) > 1_000) throw new NumberFormatException();
        return value;
    }

    private static int textCcsid(Node node, int ccsid) {
        // 65535: not converted by the system; it is text in the job's own code page.
        return node.ccsid == 0 || node.ccsid == 65535 ? ccsid : node.ccsid;
    }

    private static int countOf(Node node, Map<Node, BigDecimal> numbers) {
        BigDecimal value = numbers.get(node);
        if (value == null || value.signum() <= 0) return 0;
        return value.compareTo(BigDecimal.valueOf(MAX_BYTES)) > 0 ? MAX_BYTES : value.intValue();
    }

    private static int byteLength(Node node, Map<Node, BigDecimal> numbers) {
        int length = node.lengthNode != null ? countOf(node.lengthNode, numbers) : node.length;
        if (node.type.equals("packed")) return length / 2 + 1;
        return node.twoByte ? length * 2 : length;
    }

    private static long size(Node node, Map<Node, BigDecimal> numbers) {
        long one = 0;
        if (node.isStruct()) for (Node child : node.children) one += size(child, numbers);
        else one = byteLength(node, numbers);
        return one * (!node.array ? 1 : node.countNode != null ? countOf(node.countNode, numbers) : node.count);
    }

    // --------------------------------------------------------------- from bytes

    /** Reads the answer of a program. */
    static final class Decoder {
        private final int ccsid;
        private final Map<Node, BigDecimal> numbers;
        private final Map<String, AS400Text> converters = new LinkedHashMap<>();
        private int cells;
        private int badValues;
        private int unwrittenRows;
        private boolean cut;

        Decoder(int ccsid, Map<Node, BigDecimal> numbers) {
            this.ccsid = ccsid;
            this.numbers = new IdentityHashMap<>(numbers);
        }

        /** `answers`: bytes of each parameter; null for one that is only input. */
        Map<String, Object> decode(Program program, List<byte[]> answers) {
            List<Node> parameters = program.root.children;
            Object[] outputs = new Object[parameters.size()];
            // Lengths and counts come from other parameters, so those are read first.
            for (boolean varying : new boolean[] {false, true}) {
                for (int i = 0; i < outputs.length; i++) {
                    Node node = parameters.get(i);
                    byte[] bytes = answers.get(i);
                    if (bytes != null && node.varies() == varying) outputs[i] = read(node, new Cursor(bytes));
                }
            }
            List<Object> list = new ArrayList<>();
            for (Object output : outputs) if (output != null) list.add(output);
            Map<String, Object> json = new LinkedHashMap<>();
            json.put("outputs", list);
            json.put("badValues", badValues);
            json.put("unwrittenRows", unwrittenRows);
            json.put("cut", cut);
            return json;
        }

        private Map<String, Object> read(Node node, Cursor cursor) {
            Map<String, Object> json = new LinkedHashMap<>();
            json.put("name", node.name);
            json.put("label", node.label());
            if (node.array) {
                readTable(node, cursor, json);
            } else if (node.isStruct()) {
                json.put("kind", "struct");
                List<Object> children = new ArrayList<>();
                for (Node child : node.children) children.add(read(child, cursor));
                json.put("children", children);
            } else {
                json.put("kind", "value");
                Cell cell = readCell(node, cursor);
                if (cell.bad) badValues++;
                json.put("value", cell.json);
            }
            return json;
        }

        private void readTable(Node node, Cursor cursor, Map<String, Object> json) {
            json.put("kind", "table");
            List<Object> columns = new ArrayList<>();
            columns(node, "", columns);
            json.put("columns", columns);

            int count = node.countNode != null ? countOf(node.countNode, numbers) : node.count;
            List<Object> rows = new ArrayList<>();
            int filled = 0;
            int bad = 0;
            int unwritten = 0;
            for (int i = 0; i < count && cursor.left() > 0; i++) {
                List<Cell> cells = new ArrayList<>();
                cells(node, cursor, cells);
                boolean empty = true;
                int unreadable = 0;
                for (Cell cell : cells) {
                    if (!cell.empty) empty = false;
                    if (cell.bad) unreadable++;
                }
                if (empty && unreadable > 0) unwritten++;
                if (!empty) {
                    filled++;
                    bad += unreadable;
                }

                this.cells += cells.size();
                if (this.cells > MAX_CELLS) {
                    cut = true;
                    continue;
                }
                List<Object> values = new ArrayList<>();
                for (Cell cell : cells.subList(0, Math.min(cells.size(), MAX_COLUMNS))) values.add(cell.json);
                Map<String, Object> row = new LinkedHashMap<>();
                row.put("row", i + 1);
                row.put("empty", empty);
                row.put("cells", values);
                rows.add(row);
            }
            badValues += bad;
            unwrittenRows += unwritten;
            json.put("rows", rows);
            json.put("count", count);
            json.put("filled", filled);
            json.put("badValues", bad);
            json.put("unwrittenRows", unwritten);
        }

        /** Structures and arrays inside a row become columns such as address.city and amount[2]. */
        private void columns(Node node, String prefix, List<Object> into) {
            if (!node.isStruct()) {
                addColumn(prefix.isEmpty() ? node.name : prefix, node, into);
                return;
            }
            for (Node child : node.children) {
                String name = prefix.isEmpty() ? child.name : prefix + "." + child.name;
                int count = !child.array ? 1 : child.countNode != null ? countOf(child.countNode, numbers) : child.count;
                for (int i = 0; i < count; i++) {
                    if (into.size() >= MAX_COLUMNS) {
                        cut = true;
                        return;
                    }
                    columns(child, child.array ? name + "[" + (i + 1) + "]" : name, into);
                }
            }
        }

        private static void addColumn(String name, Node node, List<Object> into) {
            if (into.size() >= MAX_COLUMNS) return;
            Map<String, Object> column = new LinkedHashMap<>();
            column.put("name", name);
            column.put("label", node.label());
            into.add(column);
        }

        private void cells(Node node, Cursor cursor, List<Cell> into) {
            if (!node.isStruct()) {
                into.add(readCell(node, cursor));
                return;
            }
            for (Node child : node.children) {
                int count = !child.array ? 1 : child.countNode != null ? countOf(child.countNode, numbers) : child.count;
                for (int i = 0; i < count; i++) cells(child, cursor, into);
            }
        }

        private Cell readCell(Node node, Cursor cursor) {
            byte[] bytes = cursor.take(byteLength(node, numbers));
            boolean blank = filledWith(bytes, 0x40);
            boolean zero = filledWith(bytes, 0x00);
            Cell cell = new Cell();
            try {
                Object value = value(node, bytes);
                if (value instanceof BigDecimal && node.isNumber() && !insideArray(node)) numbers.put(node, (BigDecimal) value);
                cell.json = value instanceof BigDecimal ? ((BigDecimal) value).toPlainString() : value;
                cell.empty = blank || zero
                    || (value instanceof BigDecimal ? ((BigDecimal) value).signum() == 0 : String.valueOf(value).trim().isEmpty());
            } catch (RuntimeException unreadable) {
                Map<String, Object> bad = new LinkedHashMap<>();
                bad.put("hex", hex(bytes));
                bad.put("filler", blank ? "blanks" : zero ? "zeros" : null);
                cell.json = bad;
                cell.bad = true;
                cell.empty = blank || zero;
            }
            return cell;
        }

        private Object value(Node node, byte[] bytes) {
            if (bytes.length == 0) {
                if (node.isText() || node.type.equals("byte")) return "";
                throw new IllegalArgumentException("No data.");
            }
            switch (node.type) {
                case "int":
                    return new BigDecimal(node.precision == bytes.length * 8 ? new BigInteger(1, bytes) : new BigInteger(bytes));
                case "packed":
                    return new AS400PackedDecimal(node.length, node.precision).toObject(bytes);
                case "zoned":
                    return new AS400ZonedDecimal(node.length, node.precision).toObject(bytes);
                case "float":
                    return bytes.length == 4 ? String.valueOf(ByteBuffer.wrap(bytes).getFloat()) : String.valueOf(ByteBuffer.wrap(bytes).getDouble());
                case "byte":
                    return hex(bytes);
                default: {
                    int code = textCcsid(node, ccsid);
                    AS400Text converter = converters.computeIfAbsent(bytes.length + ":" + code, key -> new AS400Text(bytes.length, code));
                    // Fields have a fixed length: what fills them up is not part of the value.
                    return String.valueOf(converter.toObject(bytes)).replaceAll("[ \\x00\\u3000]+$", "");
                }
            }
        }

        private static boolean insideArray(Node node) {
            for (Node up = node; up != null; up = up.parent) if (up.array) return true;
            return false;
        }
    }

    private static final class Cell {
        Object json;
        boolean empty;
        boolean bad;
    }

    /** Goes through the bytes of a parameter; at the end it gives what is left. */
    private static final class Cursor {
        private final byte[] bytes;
        private int position;

        Cursor(byte[] bytes) {
            this.bytes = bytes;
        }

        int left() {
            return bytes.length - position;
        }

        byte[] take(int length) {
            int end = Math.min(bytes.length, position + length);
            byte[] part = Arrays.copyOfRange(bytes, position, end);
            position = end;
            return part;
        }
    }

    private static boolean filledWith(byte[] bytes, int filler) {
        for (byte value : bytes) if ((value & 0xFF) != filler) return false;
        return bytes.length > 0;
    }

    static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < Math.min(bytes.length, MAX_HEX); i++) {
            if (i > 0) text.append(' ');
            text.append(String.format("%02X", bytes[i] & 0xFF));
        }
        if (bytes.length > MAX_HEX) text.append(" …");
        return text.toString();
    }
}
