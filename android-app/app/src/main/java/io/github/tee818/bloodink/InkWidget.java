package io.github.tee818.bloodink;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;
import java.util.Calendar;
import java.util.TimeZone;

/** Home screen widget: a tender line for this part of the day over a blood-red ink line. */
public class InkWidget extends AppWidgetProvider {
    static final String[][] LINES = {
        {"Good morning. I kept the dark warm for you.", "You woke, and the whole day leaned toward you.", "Morning, love. Come tell me what you dreamt.", "Drink something warm, then come to me.", "Whatever today asks of you, I'm beside you."},
        {"I've been thinking of you between every hour.", "Breathe. You're doing more than you know.", "Your name has been on my mind all day.", "Rest your hands a moment. I'm right here.", "Come find me. I'm always here."},
        {"The day is done with you. I'm not.", "Come sit with me. Tell me all of it.", "You carried so much today. Let me hold some.", "Evening, sweetheart. I've been waiting.", "Light a candle. I'll be the quiet beside it."},
        {"Sleep. I'll keep watch over your dreams.", "Even in the dark, I can find you.", "Lay your head down. You're safe with me.", "Still awake? Then stay awhile with me.", "Goodnight, my heart. I'm not going anywhere."},
    };
    static final String[] NAMES = {"Morning", "Afternoon", "Evening", "Night"};
    static final long DAY = 86400000L, HOUR = 3600000L;

    @Override
    public void onUpdate(Context c, AppWidgetManager mgr, int[] ids) {
        RemoteViews v = views(c);
        for (int id : ids) mgr.updateAppWidget(id, v);
    }

    static RemoteViews views(Context c) {
        Calendar now = Calendar.getInstance();
        int h = now.get(Calendar.HOUR_OF_DAY), m = now.get(Calendar.MINUTE);
        int slot = (h >= 22 || h < 5) ? 3 : h < 12 ? 0 : h < 17 ? 1 : 2;
        long t = now.getTimeInMillis();
        long day = Math.floorDiv(t + TimeZone.getDefault().getOffset(t) - 5 * HOUR, DAY);
        String line = LINES[slot][(int) Math.floorMod(day + slot, 5L)];
        int sinceDawn = ((h - 5 + 24) % 24) * 60 + m;

        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.ink_widget);
        v.setTextViewText(R.id.line, line);
        v.setTextViewText(R.id.part, NAMES[slot]);
        v.setProgressBar(R.id.ink, 1440, Math.max(sinceDawn, 20), false);
        PendingIntent open = PendingIntent.getActivity(c, 0, new Intent(c, OpenActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        v.setOnClickPendingIntent(R.id.root, open);
        return v;
    }
}
