package app.quotedesk.owner;

import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieManager;
import java.net.CookiePolicy;
import java.net.HttpCookie;
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.StringJoiner;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;

/** A single, bundle-paired origin. No device-wide trust or web session. */
final class OwnerApi {
    private final URI base;
    private final SSLSocketFactory sockets;
    private final CookieManager cookies = new CookieManager(null, CookiePolicy.ACCEPT_ORIGINAL_SERVER);

    static final class Problem extends IOException {
        final int status;
        Problem(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    OwnerApi(InputStream pairing) throws Exception {
        JSONObject config = new JSONObject(new String(read(pairing, 16384), StandardCharsets.UTF_8));
        base = new URI(config.getString("origin"));
        if (!"https".equals(base.getScheme()) || base.getHost() == null || base.getUserInfo() != null ||
                base.getRawQuery() != null || base.getFragment() != null || !base.getPath().isEmpty()) {
            throw new IOException("Missing secure workspace");
        }
        byte[] der = Base64.getDecoder().decode(config.getString("root"));
        X509Certificate ca = (X509Certificate) CertificateFactory.getInstance("X.509")
                .generateCertificate(new ByteArrayInputStream(der));
        ca.checkValidity();
        KeyStore store = KeyStore.getInstance(KeyStore.getDefaultType());
        store.load(null, null);
        store.setCertificateEntry("desktop", ca);
        TrustManagerFactory factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        factory.init(store);
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, factory.getTrustManagers(), null);
        sockets = tls.getSocketFactory();
    }

    private static byte[] read(InputStream stream, int cap) throws IOException {
        if (stream == null) throw new IOException("No reply");
        try (InputStream input = stream; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            int size;
            while ((size = input.read(chunk)) >= 0) {
                if (bytes.size() + size > cap) throw new IOException("Response too large");
                bytes.write(chunk, 0, size);
            }
            return bytes.toByteArray();
        }
    }

    private static HttpsURLConnection open(URL url) throws IOException {
        HttpsURLConnection c = (HttpsURLConnection) url.openConnection();
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(9000);
        c.setReadTimeout(28000);
        c.setUseCaches(false);
        return c;
    }

    void clear() { cookies.getCookieStore().removeAll(); }
    JSONObject get(String path) throws Exception { return call(path, null); }
    JSONObject post(String path, JSONObject payload) throws Exception { return call(path, payload); }

    private JSONObject call(String path, JSONObject data) throws Exception {
        URI url = base.resolve("/api/" + path);
        if (!base.getRawAuthority().equals(url.getRawAuthority()) || !url.getPath().startsWith("/api/")) {
            throw new IOException("Unknown workspace");
        }
        HttpsURLConnection c = open(url.toURL());
        try {
            c.setSSLSocketFactory(sockets); // Platform HTTPS hostname verification stays on.
            c.setRequestProperty("X-Requested-With", "quotedesk");
            c.setRequestProperty("Accept", "application/json");
            StringJoiner jar = new StringJoiner("; ");
            for (HttpCookie cookie : cookies.getCookieStore().get(url)) {
                if (!cookie.hasExpired() && cookie.getSecure() && cookie.getName().startsWith("qd_")) {
                    jar.add(cookie.getName() + "=" + cookie.getValue());
                }
            }
            if (jar.length() > 0) c.setRequestProperty("Cookie", jar.toString());
            if (data != null) {
                byte[] body = data.toString().getBytes(StandardCharsets.UTF_8);
                c.setRequestMethod("POST");
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = c.getOutputStream()) { out.write(body); }
            }
            int code = c.getResponseCode();
            if (code >= 300 && code < 400) throw new Problem(code, "Workspace address changed.");
            cookies.put(url, c.getHeaderFields());
            byte[] bytes = read(code >= 400 ? c.getErrorStream() : c.getInputStream(), 12 * 1024 * 1024);
            JSONObject reply = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
            if (code < 200 || code >= 300) throw new Problem(code, reply.optString("error", "Workspace unavailable."));
            return reply;
        } finally { c.disconnect(); }
    }

    static String upi(JSONObject qr) throws Exception {
        String value = qr.getString("upi");
        URI uri = new URI(value);
        if (!value.startsWith("upi://pay?") || uri.getRawFragment() != null || value.length() > 1800) {
            throw new IOException("Not a payment code");
        }
        Map<String, String> fields = new HashMap<>();
        for (String pair : uri.getRawQuery().split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length != 2 || !kv[0].matches("pa|pn|am|cu|tr|tn") ||
                    fields.put(kv[0], URLDecoder.decode(kv[1], "UTF-8")) != null) throw new IOException("Invalid UPI");
        }
        if (!qr.getString("upiId").equals(fields.get("pa")) || !qr.getString("ref").equals(fields.get("tr")) ||
                !"INR".equals(fields.get("cu")) || qr.getDouble("amount") <= 0 ||
                !String.format(Locale.ROOT, "%.2f", qr.getDouble("amount")).equals(fields.get("am"))) {
            throw new IOException("Check the invoice");
        }
        return value;
    }

    // Provider-hosted images use system TLS, not the private app jar or trust store.
    static byte[] providerImage(JSONObject qr) throws Exception {
        URL url = new URL(qr.getString("image"));
        if (!"razorpay".equals(qr.getString("gateway")) || !"https".equals(url.getProtocol()) ||
                url.getUserInfo() != null || (url.getPort() != -1 && url.getPort() != 443) ||
                !url.getHost().matches("(?i)(?:[a-z0-9-]+\\.)*(?:rzp\\.io|razorpay\\.com|razorpaycdn\\.com)")) {
            throw new IOException("Unknown QR provider");
        }
        HttpsURLConnection remote = open(url);
        try {
            if (remote.getResponseCode() != 200 || !String.valueOf(remote.getContentType()).startsWith("image/")) {
                throw new IOException("QR image unavailable");
            }
            return read(remote.getInputStream(), 1024 * 1024);
        } finally { remote.disconnect(); }
    }
}
