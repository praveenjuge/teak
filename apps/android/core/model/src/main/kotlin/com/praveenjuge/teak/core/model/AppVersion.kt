package com.praveenjuge.teak.core.model

object AppVersion {
    private val VERSION = Regex("^[0-9]{1,6}(\\.[0-9]{1,6}){0,3}$")

    fun parse(value: String): List<Int>? {
        val trimmed = value.trim()
        return if (VERSION.matches(trimmed)) trimmed.split('.').map(String::toInt) else null
    }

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
