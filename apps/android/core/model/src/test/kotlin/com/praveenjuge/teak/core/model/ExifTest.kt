package com.praveenjuge.teak.core.model

import kotlinx.serialization.Serializable
import org.junit.Test
import java.util.Locale
import kotlin.test.assertEquals

/** Runs the rows in `exif.json`, which the web's `formatExifFields` test and Apple's `ExifFacts` run too. */
class ExifTest {
    @Serializable
    private data class Row(val name: String, val exif: ImageExif, val fields: List<List<String>>)

    @Serializable
    private data class Rows(val rows: List<Row>)

    @Test
    fun `shows the camera facts the web shows`() {
        for (row in Fixtures.load<Rows>("exif").rows) {
            val expected = row.fields.map { (key, value) -> DetailRow(UiText.of("native.details.$key"), value) }
            assertEquals(expected, Exif.rows(row.exif, Locale.US), row.name)
        }
    }
}
