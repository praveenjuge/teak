package com.praveenjuge.teak.core.model

import kotlinx.serialization.json.Json

object Fixtures {
    val json = Json { ignoreUnknownKeys = true }

    fun text(name: String): String =
        checkNotNull(Fixtures::class.java.getResource("/$name.json")) { "No $name fixture on the test classpath" }.readText()

    inline fun <reified T> load(name: String): T = json.decodeFromString(text(name))
}
