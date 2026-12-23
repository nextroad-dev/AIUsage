package expo.modules.usageandroidwidget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import kotlin.math.roundToInt

/**
 * Home screen widget for remaining AI subscription quota.
 *
 * The JavaScript side writes a compact JSON payload into private SharedPreferences (see
 * `src/widgets/android-payload.ts`); this provider renders the latest stored copy. Nothing here
 * reaches the network, and a missing or malformed payload simply renders the empty state.
 *
 * The payload is untrusted input: every read is guarded. If a reset passes while the app is
 * offline the last confirmed usage is kept and marked due instead of fabricating a fresh 0%.
 */
class UsageWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray,
  ) {
    for (widgetId in appWidgetIds) {
      updateWidget(
        context.applicationContext,
        appWidgetManager,
        widgetId,
        appWidgetManager.getAppWidgetOptions(widgetId),
      )
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle,
  ) {
    updateWidget(context.applicationContext, appWidgetManager, appWidgetId, newOptions)
  }

  companion object {
    /** Store the latest payload and redraw every placed widget. Never throws. */
    fun saveAndRefresh(context: Context, payloadJson: String) {
      try {
        val appContext = context.applicationContext
        appContext
          .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
          .edit()
          .putString(KEY_PAYLOAD, payloadJson)
          .apply()
        updateAll(appContext)
      } catch (_: Exception) {
        // Widgets are optional; a storage failure must not affect the app.
      }
    }

    /** Drop the stored payload and redraw every placed widget as empty. Never throws. */
    fun clear(context: Context) {
      try {
        val appContext = context.applicationContext
        appContext
          .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
          .edit()
          .remove(KEY_PAYLOAD)
          .apply()
        updateAll(appContext)
      } catch (_: Exception) {
        // Best effort.
      }
    }

    /** Redraw all widgets placed for this app. Never throws. */
    fun updateAll(context: Context) {
      try {
        val appContext = context.applicationContext
        val manager = AppWidgetManager.getInstance(appContext) ?: return
        val component = ComponentName(appContext, UsageWidgetProvider::class.java)
        val widgetIds = manager.getAppWidgetIds(component) ?: return
        for (widgetId in widgetIds) {
          updateWidget(
            appContext,
            manager,
            widgetId,
            manager.getAppWidgetOptions(widgetId),
          )
        }
      } catch (_: Exception) {
        // Never crash the caller or the widget host.
      }
    }
  }
}

private const val PREFS_NAME = "usage_android_widget"
private const val KEY_PAYLOAD = "payload"
private const val MEDIUM_MIN_WIDTH_DP = 220
private const val STALE_AFTER_MS = 6L * 60L * 60L * 1000L

private data class MeterData(
  val short: String,
  val used: Double,
  val pctText: String,
  val level: String,
  val resetText: String,
  val isDue: Boolean = false,
)

private data class AccountData(
  val name: String,
  val meters: List<MeterData>,
  val readHint: String = "",
)

private data class PayloadData(
  val accounts: List<AccountData>,
  val emptyText: String,
  val resetsLabel: String,
  val dueLabel: String,
  val refreshLabel: String,
)

private data class MeterSlotIds(
  val container: Int,
  val label: Int,
  val pct: Int,
  val barGood: Int,
  val barWarn: Int,
  val barBad: Int,
  val reset: Int,
)

private data class MediumRowIds(
  val container: Int,
  val name: Int,
  val meter: Int,
  val pct: Int,
  val barGood: Int,
  val barWarn: Int,
  val barBad: Int,
  val reset: Int,
)

private fun updateWidget(
  context: Context,
  manager: AppWidgetManager,
  widgetId: Int,
  options: Bundle?,
) {
  try {
    val minWidth = options?.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0) ?: 0
    if (minWidth >= MEDIUM_MIN_WIDTH_DP) {
      bindMediumWidget(context, manager, widgetId)
    } else {
      bindSmallWidget(context, manager, widgetId)
    }
  } catch (_: Exception) {
    // Keep whatever the widget showed before rather than crashing the host.
  }
}

private fun readPayload(context: Context, nowMs: Long): PayloadData? {
  val raw =
    try {
      context
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getString(KEY_PAYLOAD, null)
    } catch (_: Exception) {
      null
    }
  if (raw.isNullOrBlank()) return null
  return try {
    val root = JSONObject(raw)
    val accounts = ArrayList<AccountData>()
    val rawDueLabel = root.optString("dueLabel", "")
    val dueLabel = rawDueLabel.ifEmpty { "Due" }
    val staleLabel = root.optString("staleLabel", "").ifEmpty {
      context.getString(R.string.usage_widget_stale)
    }
    val failedLabel = root.optString("failedLabel", "").ifEmpty {
      context.getString(R.string.usage_widget_refresh_failed)
    }
    val accountsJson = root.optJSONArray("accounts")
    if (accountsJson != null) {
      var i = 0
      while (i < accountsJson.length()) {
        val accountJson = accountsJson.optJSONObject(i)
        if (accountJson != null) {
          val meters = ArrayList<MeterData>()
          val metersJson = accountJson.optJSONArray("meters")
          if (metersJson != null) {
            var j = 0
            while (j < metersJson.length()) {
              val meterJson = metersJson.optJSONObject(j)
              if (meterJson != null) meters.add(parseMeter(meterJson, nowMs, dueLabel))
              j++
            }
          }
          if (meters.isNotEmpty()) {
            val fallbackName = context.getString(R.string.usage_widget_name)
            val name = accountJson.optString("name", "").trim().ifEmpty { fallbackName }
            accounts.add(
              AccountData(name, meters, accountReadHint(accountJson, nowMs, staleLabel, failedLabel)),
            )
          }
        }
        i++
      }
    }
    val fallbackEmpty = context.getString(R.string.usage_widget_empty)
    PayloadData(
      accounts = accounts,
      emptyText = root.optString("emptyText", "").ifEmpty { fallbackEmpty },
      resetsLabel = root.optString("resetsLabel", ""),
      dueLabel = dueLabel,
      refreshLabel = root.optString("refreshLabel", ""),
    )
  } catch (_: Exception) {
    null
  }
}

private fun accountReadHint(
  json: JSONObject,
  nowMs: Long,
  staleLabel: String,
  failedLabel: String,
): String {
  val freshness = json.optString("freshness", "")
  val freshnessText = json.optString("freshnessText", "")
  val lastReadText = json.optString("lastReadText", "")
  val observedAt = json.optDouble("observedAt", Double.NaN)
  val hasObservation = observedAt.isFinite() && observedAt >= 0.0 && observedAt <= nowMs.toDouble()
  val staleAt = json.optDouble("staleAt", Double.NaN).let {
    if (it.isFinite() && it > 0.0) it else observedAt + STALE_AFTER_MS + 1L
  }
  // The root updatedAt is the payload build time, not a provider observation. Old version-1
  // payloads have no per-account time; never manufacture a "last read" from that root field.
  return when {
    freshness == "failed" -> freshnessText.ifEmpty { failedLabel }
    freshness == "stale" -> freshnessText.ifEmpty { staleLabel }
    hasObservation && staleAt <= nowMs.toDouble() -> staleLabel
    freshnessText.isNotEmpty() -> freshnessText
    hasObservation -> lastReadText
    else -> ""
  }
}

private fun parseMeter(json: JSONObject, nowMs: Long, dueLabel: String): MeterData {
  val rawUsed = json.optDouble("used", -1.0)
  val used = if (rawUsed.isNaN() || rawUsed.isInfinite()) -1.0 else rawUsed
  val resetsAt = json.optLong("resetsAt", 0L)
  val label = json.optString("label", "")
  val short = json.optString("short", "").ifEmpty { label }
  var level = json.optString("level", "")
  var pctText = json.optString("pctText", "")
  var resetText = json.optString("resetText", "")
  var isDue = json.optBoolean("due", false)

  // Offline honesty: a reset that has passed without fresh provider data keeps the last
  // confirmed usage figures and marks the window due instead of fabricating 0%.
  val expired = resetsAt > 0L && resetsAt <= nowMs
  if (expired) isDue = true
  if (isDue) resetText = dueLabel

  if (level != "good" && level != "warn" && level != "bad" && level != "unknown") {
    level = when {
      used < 0.0 -> "unknown"
      used >= 0.85 -> "bad"
      used >= 0.6 -> "warn"
      else -> "good"
    }
  } else if (used < 0.0) {
    level = "unknown"
  }
  if (pctText.isEmpty()) {
    pctText =
      if (used < 0.0) {
        "—"
      } else {
        "${(used.coerceAtLeast(0.0) * 100.0).roundToInt()}%"
      }
  }
  return MeterData(short, used, pctText, level, resetText, isDue)
}

private fun bindSmallWidget(context: Context, manager: AppWidgetManager, widgetId: Int) {
  val views = RemoteViews(context.packageName, R.layout.usage_widget_small)
  val payload = readPayload(context, System.currentTimeMillis())
  val top = payload?.accounts?.firstOrNull()
  val meters = top?.meters?.take(2).orEmpty()
  val resetsLabel = payload?.resetsLabel.orEmpty()
  val dueLabel = payload?.dueLabel ?: "Due"

  views.setOnClickPendingIntent(
    R.id.small_root,
    appPendingIntent(context, refresh = false, requestCode = 1),
  )
  views.setOnClickPendingIntent(
    R.id.small_refresh,
    appPendingIntent(context, refresh = true, requestCode = 2),
  )
  views.setTextViewText(R.id.small_title, top?.name ?: context.getString(R.string.usage_widget_name))
  val readHint = top?.readHint.orEmpty()
  views.setViewVisibility(R.id.small_freshness, if (readHint.isEmpty()) View.GONE else View.VISIBLE)
  views.setTextViewText(R.id.small_freshness, readHint)

  if (payload != null) {
    views.setViewVisibility(R.id.small_refresh, View.VISIBLE)
    views.setTextViewText(R.id.small_refresh, refreshText(payload.refreshLabel))
  } else {
    views.setViewVisibility(R.id.small_refresh, View.GONE)
  }

  if (top == null || meters.isEmpty()) {
    views.setViewVisibility(R.id.small_empty, View.VISIBLE)
    views.setTextViewText(
      R.id.small_empty,
      payload?.emptyText ?: context.getString(R.string.usage_widget_empty),
    )
    views.setViewVisibility(R.id.small_meter1, View.GONE)
    views.setViewVisibility(R.id.small_meter2, View.GONE)
  } else {
    views.setViewVisibility(R.id.small_empty, View.GONE)
    bindSmallMeter(views, 1, meters.getOrNull(0), resetsLabel, dueLabel)
    bindSmallMeter(views, 2, meters.getOrNull(1), resetsLabel, dueLabel)
  }
  manager.updateAppWidget(widgetId, views)
}

private fun bindMediumWidget(context: Context, manager: AppWidgetManager, widgetId: Int) {
  val views = RemoteViews(context.packageName, R.layout.usage_widget_medium)
  val payload = readPayload(context, System.currentTimeMillis())

  views.setOnClickPendingIntent(
    R.id.medium_root,
    appPendingIntent(context, refresh = false, requestCode = 1),
  )
  views.setOnClickPendingIntent(
    R.id.medium_refresh,
    appPendingIntent(context, refresh = true, requestCode = 2),
  )
  views.setTextViewText(R.id.medium_title, context.getString(R.string.usage_widget_name))

  if (payload != null) {
    views.setViewVisibility(R.id.medium_refresh, View.VISIBLE)
    views.setTextViewText(R.id.medium_refresh, refreshText(payload.refreshLabel))
  } else {
    views.setViewVisibility(R.id.medium_refresh, View.GONE)
  }

  val accounts = payload?.accounts?.take(3).orEmpty()
  if (accounts.isEmpty()) {
    views.setViewVisibility(R.id.medium_empty, View.VISIBLE)
    views.setTextViewText(
      R.id.medium_empty,
      payload?.emptyText ?: context.getString(R.string.usage_widget_empty),
    )
    for (index in 1..3) {
      views.setViewVisibility(mediumRowIds(index).container, View.GONE)
    }
  } else {
    views.setViewVisibility(R.id.medium_empty, View.GONE)
    val resetsLabel = payload?.resetsLabel.orEmpty()
    val dueLabel = payload?.dueLabel ?: "Due"
    for (index in 1..3) {
      val account = accounts.getOrNull(index - 1)
      val meter = account?.meters?.firstOrNull()
      val ids = mediumRowIds(index)
      if (account == null || meter == null) {
        views.setViewVisibility(ids.container, View.GONE)
      } else {
        views.setViewVisibility(ids.container, View.VISIBLE)
        views.setTextViewText(ids.name, account.name)
        bindMeterSlot(
          views = views,
          labelId = ids.meter,
          pctId = ids.pct,
          barGoodId = ids.barGood,
          barWarnId = ids.barWarn,
          barBadId = ids.barBad,
          resetId = ids.reset,
          meter = meter,
          resetsLabel = resetsLabel,
          dueLabel = dueLabel,
          readHint = account.readHint,
        )
      }
    }
  }
  manager.updateAppWidget(widgetId, views)
}

private fun bindSmallMeter(
  views: RemoteViews,
  index: Int,
  meter: MeterData?,
  resetsLabel: String,
  dueLabel: String,
) {
  val ids = smallMeterIds(index)
  if (meter == null) {
    views.setViewVisibility(ids.container, View.GONE)
    return
  }
  views.setViewVisibility(ids.container, View.VISIBLE)
  bindMeterSlot(
    views = views,
    labelId = ids.label,
    pctId = ids.pct,
    barGoodId = ids.barGood,
    barWarnId = ids.barWarn,
    barBadId = ids.barBad,
    resetId = ids.reset,
    meter = meter,
    resetsLabel = resetsLabel,
    dueLabel = dueLabel,
  )
}

private fun bindMeterSlot(
  views: RemoteViews,
  labelId: Int,
  pctId: Int,
  barGoodId: Int,
  barWarnId: Int,
  barBadId: Int,
  resetId: Int,
  meter: MeterData,
  resetsLabel: String,
  dueLabel: String,
  readHint: String = "",
) {
  views.setTextViewText(labelId, meter.short)
  views.setTextViewText(pctId, meter.pctText)
  views.setTextColor(pctId, Color.parseColor(levelColor(meter.level)))
  bindBar(views, barGoodId, barWarnId, barBadId, meter.level, progressFor(meter.used))

  val isDue = meter.isDue || (dueLabel.isNotEmpty() && meter.resetText == dueLabel)
  val resetHint =
    when {
      meter.resetText.isEmpty() -> ""
      isDue -> meter.resetText
      resetsLabel.isEmpty() -> meter.resetText
      else -> "$resetsLabel ${meter.resetText}"
    }
  // Reuse the medium row's existing hint line so three accounts still fit. Due remains visible
  // alongside the account warning/observation, and readings are never changed by these labels.
  val hint = listOf(readHint, resetHint).filter { it.isNotEmpty() }.joinToString(" · ")
  if (hint.isEmpty()) {
    views.setViewVisibility(resetId, View.GONE)
  } else {
    views.setViewVisibility(resetId, View.VISIBLE)
    views.setTextViewText(resetId, hint)
  }
}

/**
 * One ProgressBar per level, only the active one visible: RemoteViews cannot call
 * ProgressBar.setProgressDrawable, and setProgressBar only changes max/progress.
 */
private fun bindBar(
  views: RemoteViews,
  goodId: Int,
  warnId: Int,
  badId: Int,
  level: String,
  progress: Int,
) {
  val chosen =
    when (level) {
      "warn" -> warnId
      "bad" -> badId
      else -> goodId
    }
  views.setViewVisibility(goodId, if (chosen == goodId) View.VISIBLE else View.GONE)
  views.setViewVisibility(warnId, if (chosen == warnId) View.VISIBLE else View.GONE)
  views.setViewVisibility(badId, if (chosen == badId) View.VISIBLE else View.GONE)
  views.setProgressBar(chosen, 100, progress.coerceIn(0, 100), false)
}

private fun progressFor(used: Double): Int =
  if (used < 0.0) 0 else (used.coerceIn(0.0, 1.0) * 100.0).roundToInt()

private fun levelColor(level: String): String =
  when (level) {
    "good" -> "#30A46C"
    "warn" -> "#F5A524"
    "bad" -> "#E5484D"
    else -> "#8A8F98"
  }

private fun refreshText(label: String): String = if (label.isEmpty()) "↻" else "↻ $label"

private fun appPendingIntent(
  context: Context,
  refresh: Boolean,
  requestCode: Int,
): PendingIntent {
  val uri = Uri.parse(if (refresh) "usage://?refresh=1" else "usage://")
  val viewIntent =
    Intent(Intent.ACTION_VIEW, uri).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
  val intent =
    try {
      if (viewIntent.resolveActivity(context.packageManager) != null) {
        viewIntent
      } else {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
        if (launch != null) {
          if (refresh) {
            launch.action = Intent.ACTION_VIEW
            launch.data = uri
          }
          launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          launch
        } else {
          viewIntent
        }
      }
    } catch (_: Exception) {
      viewIntent
    }
  return PendingIntent.getActivity(
    context,
    requestCode,
    intent,
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )
}

private fun smallMeterIds(index: Int): MeterSlotIds =
  if (index == 1) {
    MeterSlotIds(
      container = R.id.small_meter1,
      label = R.id.small_meter1_label,
      pct = R.id.small_meter1_pct,
      barGood = R.id.small_meter1_bar_good,
      barWarn = R.id.small_meter1_bar_warn,
      barBad = R.id.small_meter1_bar_bad,
      reset = R.id.small_meter1_reset,
    )
  } else {
    MeterSlotIds(
      container = R.id.small_meter2,
      label = R.id.small_meter2_label,
      pct = R.id.small_meter2_pct,
      barGood = R.id.small_meter2_bar_good,
      barWarn = R.id.small_meter2_bar_warn,
      barBad = R.id.small_meter2_bar_bad,
      reset = R.id.small_meter2_reset,
    )
  }

private fun mediumRowIds(index: Int): MediumRowIds =
  when (index) {
    1 ->
      MediumRowIds(
        container = R.id.medium_row1,
        name = R.id.medium_row1_name,
        meter = R.id.medium_row1_meter,
        pct = R.id.medium_row1_pct,
        barGood = R.id.medium_row1_bar_good,
        barWarn = R.id.medium_row1_bar_warn,
        barBad = R.id.medium_row1_bar_bad,
        reset = R.id.medium_row1_reset,
      )
    2 ->
      MediumRowIds(
        container = R.id.medium_row2,
        name = R.id.medium_row2_name,
        meter = R.id.medium_row2_meter,
        pct = R.id.medium_row2_pct,
        barGood = R.id.medium_row2_bar_good,
        barWarn = R.id.medium_row2_bar_warn,
        barBad = R.id.medium_row2_bar_bad,
        reset = R.id.medium_row2_reset,
      )
    else ->
      MediumRowIds(
        container = R.id.medium_row3,
        name = R.id.medium_row3_name,
        meter = R.id.medium_row3_meter,
        pct = R.id.medium_row3_pct,
        barGood = R.id.medium_row3_bar_good,
        barWarn = R.id.medium_row3_bar_warn,
        barBad = R.id.medium_row3_bar_bad,
        reset = R.id.medium_row3_reset,
      )
  }
