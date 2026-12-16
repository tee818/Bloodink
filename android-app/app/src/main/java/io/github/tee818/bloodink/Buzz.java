package io.github.tee818.bloodink;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Reads his newest reach-out message (the outbox document beside her Bloodink sync document)
 * and her "show his words" choice. Reads only; writes nothing to Bloodink. Kept on this phone.
 */
final class Buzz {
    static final String PREFS = "ink";

    static boolean connected(Context c) {
        SharedPreferences sp = c.getSharedPreferences(PREFS, 0);
        return sp.contains("p") && sp.contains("k") && sp.contains("s");
    }

    static void fetch(Context c) throws Exception {
        SharedPreferences sp = c.getSharedPreferences(PREFS, 0);
        String p = sp.getString("p", ""), k = sp.getString("k", ""), s = sp.getString("s", "");
        if (p.isEmpty() || k.isEmpty() || s.isEmpty()) return;
        String base = "https://firestore.googleapis.com/v1/projects/" + enc(p)
                + "/databases/(default)/documents/bloodink_sync/";
        String key = "?key=" + enc(k);

        JSONObject box = get(base + enc(s + "__outbox") + key + "&mask.fieldPaths=items");
        String text = "";
        long at = 0;
        JSONArray vals = path(box, "fields", "items", "arrayValue").optJSONArray("values");
        if (vals != null) {
            for (int i = 0; i < vals.length(); i++) {
                JSONObject f = path(vals.optJSONObject(i), "mapValue", "fields");
                String t = path(f, "content").optString("stringValue", "");
                long a = num(path(f, "at"));
                if (!t.trim().isEmpty() && a > at) { at = a; text = t.trim(); }
            }
        }

        JSONObject reach = get(base + enc(s + "__reach") + key
                + "&mask.fieldPaths=settings.showWords&mask.fieldPaths=settings.charName");
        JSONObject set = path(reach, "fields", "settings", "mapValue", "fields");
        boolean show = path(set, "showWords").optBoolean("booleanValue", false);
        String name = path(set, "charName").optString("stringValue", "").trim();

        sp.edit().putString("text", text).putLong("at", at).putBoolean("show", show)
                .putString("name", name.isEmpty() ? "Sephy" : name).apply();
    }

    private static JSONObject get(String url) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection();
        h.setConnectTimeout(8000);
        h.setReadTimeout(8000);
        try {
            int code = h.getResponseCode();
            if (code == 404) return new JSONObject();
            if (code != 200) throw new Exception("Firestore " + code);
            StringBuilder b = new StringBuilder();
            try (BufferedReader r = new BufferedReader(new InputStreamReader(h.getInputStream(), "UTF-8"))) {
                String line;
                while ((line = r.readLine()) != null) b.append(line).append('\n');
            }
            return new JSONObject(b.toString());
        } finally {
            h.disconnect();
        }
    }

    private static JSONObject path(JSONObject o, String... keys) {
        for (String k : keys) {
            if (o == null) break;
            o = o.optJSONObject(k);
        }
        return o == null ? new JSONObject() : o;
    }

    private static long num(JSONObject v) {
        if (v.has("integerValue")) { try { return Long.parseLong(v.optString("integerValue")); } catch (Exception e) { return 0; } }
        if (v.has("doubleValue")) return (long) v.optDouble("doubleValue");
        return 0;
    }

    private static String enc(String x) throws Exception { return URLEncoder.encode(x, "UTF-8").replace("+", "%20"); }
}
