package expo.modules.usageandroidwidget

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Expo bridge for the Android home screen widget. The JavaScript side builds the payload and
 * calls `updateWidget`; `UsageWidgetProvider` renders it. All work is best-effort: widget
 * failures never surface as JS exceptions.
 */
class UsageAndroidWidgetModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("UsageAndroidWidget")

    AsyncFunction("updateWidget") { payloadJson: String ->
      val context = appContext.reactContext
      if (context == null) {
        false
      } else {
        try {
          UsageWidgetProvider.saveAndRefresh(context.applicationContext, payloadJson)
          true
        } catch (_: Exception) {
          false
        }
      }
    }

    AsyncFunction("clearWidget") {
      val context = appContext.reactContext
      if (context != null) {
        try {
          UsageWidgetProvider.clear(context.applicationContext)
        } catch (_: Exception) {
          // Best effort; widgets are optional.
        }
      }
    }
  }
}
