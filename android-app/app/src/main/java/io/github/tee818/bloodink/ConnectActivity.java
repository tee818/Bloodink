package io.github.tee818.bloodink;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

/** Opened by the "Connect the widget" button in Bloodink's settings. Asks first, then keeps the details. */
public class ConnectActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent in = getIntent();
        Uri u = in.getData();
        final String p = pick(in, u, "p"), k = pick(in, u, "k"), s = pick(in, u, "s");
        if (p.isEmpty() || k.isEmpty() || s.isEmpty()) {
            Toast.makeText(this, "That didn't carry the widget details. Try the button in Bloodink again.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        new AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle("Show his messages on your widget?")
                .setMessage("Your Bloodink widget will show the newest message he sends you, the way your \"Show his words\" setting in Bloodink allows.")
                .setPositiveButton("Show them", (d, w) -> {
                    getSharedPreferences(Buzz.PREFS, 0).edit()
                            .putString("p", p).putString("k", k).putString("s", s).apply();
                    InkWidget.refreshAll(this);
                    Toast.makeText(this, "Your widget will show his messages 🖤", Toast.LENGTH_LONG).show();
                    finish();
                })
                .setNegativeButton("Not now", (d, w) -> finish())
                .setOnCancelListener(d -> finish())
                .show();
    }

    private static String pick(Intent in, Uri u, String name) {
        String v = in.getStringExtra(name);
        if ((v == null || v.isEmpty()) && u != null) v = u.getQueryParameter(name);
        return v == null ? "" : v.trim();
    }
}
