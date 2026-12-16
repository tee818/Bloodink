package io.github.tee818.bloodink;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.browser.customtabs.CustomTabColorSchemeParams;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsServiceConnection;
import androidx.browser.customtabs.CustomTabsSession;
import androidx.browser.trusted.TrustedWebActivityIntentBuilder;

/** Opens Bloodink inside Chrome, so it uses the same chats and memories as Bloodink in Chrome. */
public class OpenActivity extends Activity {
    static final String URL = "https://tee818.github.io/Bloodink/";
    static final String CHROME = "com.android.chrome";
    static final int DARK = 0xFF1A090D;

    private CustomTabsServiceConnection conn;
    private boolean bound, done;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        InkWidget.refreshAll(this);
        if (!installed(CHROME)) { plain(null); return; }
        conn = new CustomTabsServiceConnection() {
            @Override
            public void onCustomTabsServiceConnected(ComponentName name, CustomTabsClient client) {
                if (done) return;
                try {
                    client.warmup(0);
                    CustomTabsSession session = client.newSession(null);
                    if (session == null) { plain(CHROME); return; }
                    CustomTabColorSchemeParams colors = new CustomTabColorSchemeParams.Builder()
                            .setToolbarColor(DARK).setNavigationBarColor(DARK).build();
                    new TrustedWebActivityIntentBuilder(Uri.parse(URL))
                            .setDefaultColorSchemeParams(colors)
                            .build(session)
                            .launchTrustedWebActivity(OpenActivity.this);
                    done = true;
                    finish();
                } catch (Exception e) {
                    plain(CHROME);
                }
            }
            @Override
            public void onServiceDisconnected(ComponentName name) { }
        };
        bound = CustomTabsClient.bindCustomTabsService(this, CHROME, conn);
        if (!bound) { plain(CHROME); return; }
        new Handler(Looper.getMainLooper()).postDelayed(() -> { if (!done) plain(CHROME); }, 4000);
    }

    /** A plain Chrome tab (same storage as Chrome), or any browser if Chrome is missing. */
    private void plain(String pkg) {
        if (done) return;
        done = true;
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (pkg != null) i.setPackage(pkg);
        try { startActivity(i); } catch (Exception e) {
            try { startActivity(i.setPackage(null)); } catch (Exception ignored) { }
        }
        finish();
    }

    private boolean installed(String pkg) {
        try { getPackageManager().getPackageInfo(pkg, 0); return true; }
        catch (PackageManager.NameNotFoundException e) { return false; }
    }

    @Override
    protected void onDestroy() {
        if (bound && conn != null) { try { unbindService(conn); } catch (Exception ignored) { } }
        super.onDestroy();
    }
}
