package com.praveenjuge.teak.core.model

/**
 * The app's version against the oldest one the backend still serves, as
 * `isAppVersionBelow` (packages/convex/shared/appVersions.ts) reads them.
 */
object AppVersion {
    private val VERSION = Regex("^[0-9]{1,6}(\\.[0-9]{1,6}){0,3}$")

    /** "1.0.97" → [1, 0, 97]; null for anything but 1–4 dot-separated numbers. */
    fun parse(value: String): List<Int>? {
        val trimmed = value.trim()
        return if (VERSION.matches(trimmed)) trimmed.split('.').map(String::toInt) else null
    }

    /**
     * True only when both versions read and [current] is older than [minimum].
     * Missing parts count as 0; a version that doesn't read never blocks the app.
     */
    fun isBelow(current: String, minimum: String): Boolean {
        val have = parse(current) ?: return false
        val need = parse(minimum) ?: return false
        for (index in 0 until maxOf(have.size, need.size)) {
            val mine = have.getOrElse(index) { 0 }
            val oldest = need.getOrElse(index) { 0 }
            if (mine != oldest) return mine < oldest
        }
        return false
    }
}
