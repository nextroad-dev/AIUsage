import { requireOptionalNativeModule } from 'expo-modules-core';

/** Native side of the Android home screen widget; see `android/src/main/java/...`. */
export interface AndroidWidgetNativeModule {
  /** Store the serialized widget payload and redraw every placed widget. */
  updateWidget(payloadJson: string): Promise<boolean>;
  /** Forget the stored payload and redraw every placed widget as empty. */
  clearWidget(): Promise<void>;
}

/**
 * The module is part of the native build, so it is absent in Expo Go and in builds made before it
 * was added. Resolved on each call: caching `null` would keep reporting unavailability after the
 * module exists.
 */
export function androidWidgetNativeModule(): AndroidWidgetNativeModule | null {
  try {
    return requireOptionalNativeModule<AndroidWidgetNativeModule>('UsageAndroidWidget');
  } catch {
    return null;
  }
}
