plugins {
    alias(libs.plugins.teak.jvm.library)
    alias(libs.plugins.kotlin.serialization)
}

dependencies {
    api(libs.kotlinx.serialization.json)
}

sourceSets.named("test") {
    resources.srcDir(rootDir.resolve("../../packages/shared/__tests__/fixtures"))
}
