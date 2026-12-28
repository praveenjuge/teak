plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.android.test) apply false
    alias(libs.plugins.kotlin.jvm) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.ksp) apply false
    alias(libs.plugins.hilt) apply false
    alias(libs.plugins.baselineprofile) apply false
    alias(libs.plugins.posthog) apply false
}

// Robolectric downloads the Android systems its tests run on while they run, outside Gradle's cache, so a
// slow Maven Central failed them. Gradle fetches them first instead, and TeakAndroid.kt keeps the tests offline.
tasks.register<Sync>("robolectricAndroid") {
    description = "Collects the Android systems the unit tests run on."
    // One configuration each: in a shared one, Gradle keeps only the newest version of an artifact.
    listOf(libs.robolectric.android12L, libs.robolectric.android16).forEach {
        from(configurations.detachedConfiguration(dependencies.create(it.get())))
    }
    into(layout.buildDirectory.dir("robolectric"))
}
