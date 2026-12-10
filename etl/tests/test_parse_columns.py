"""Column-position parsing of DOE price tables (no network, no PDFs).

The tests build word lists in the same shape `pdfplumber.extract_words()` returns, so
they pin the layout rules that decide which brand a price belongs to. Those rules are
where wrong prices come from: DOE prints a low-high pair per brand, omits brands that
do not operate in an area, and repeats fuel names in a summary block whose columns
mean something else entirely.
"""

from __future__ import annotations

import pytest

from src.parse_bulletin import (
    BulletinNotMachineReadable,
    ParsedPrice,
    _assign_prices_by_column,
    _cluster_words_into_rows,
    _find_header_anchors,
    _match_fuel_label,
    _parse_fuel_line,
    _parse_fuel_line_with_area,
    _reject_corrupt_text_layer,
    detect_company_columns,
    missing_core_fuels,
    _propagate_block_areas,
    ColumnAnchor,
    _assign_page_prices,
    _scanned_continuation_header,
)


def test_city_blocks_restart_when_zero_stock_ron100_rows_were_omitted():
    rows = [('', 'RON 95', {'PETRON': [70]}), ('Manila', 'RON 91', {'PETRON': [69]}),
            ('', 'DIESEL', {'PETRON': [80]}), ('', 'RON 95', {'PETRON': [72]}),
            ('Makati', 'RON 91', {'PETRON': [71]}), ('', 'DIESEL', {'PETRON': [82]})]
    assert [area for area, _, _ in _propagate_block_areas(rows)] == ['Manila'] * 3 + ['Makati'] * 3


def test_scanned_cell_boundaries_keep_unknown_brands_and_overall_ranges_out_of_prices():
    anchors = [ColumnAnchor(145, 'PETRON', 'PETRON', 120, 170),
        ColumnAnchor(195, 'UNKNOWN', None, 170, 220),
        ColumnAnchor(245, 'SHELL', 'SHELL', 220, 270),
        ColumnAnchor(300, 'OVERALL', None, 270, 330)]
    row = [{'text': text, 'x0': x, 'x1': x + 8, 'top': 20, 'bottom': 28}
           for text, x in [('RON', 80), ('91', 100), ('70.00', 122), ('72.00', 155),
                           ('1.00', 190), ('75.00', 225), ('80.00', 260), ('1.00', 290)]]
    assert _assign_prices_by_column(row, anchors)[2] == {'PETRON': [70, 72], 'SHELL': [75, 80]}


def test_city_cell_between_product_rows_still_labels_the_entire_block():
    anchors = [ColumnAnchor(35, 'CITY / MUNICIPALITY', None, 10, 60),
        ColumnAnchor(85, 'PRODUCT', None, 60, 110), ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160)]
    def row(values, y):
        return [{'text': value, 'x0': x, 'x1': x + 8, 'top': y, 'bottom': y + 4} for value, x in values]
    rows = [row([('RON', 70), ('95', 90), ('70.00', 120)], 20),
            row([('Manila', 20)], 28),
            row([('RON', 70), ('91', 90), ('69.00', 120)], 35),
            row([('DIESEL', 70), ('80.00', 120)], 50)]
    values = _propagate_block_areas(_assign_page_prices(rows, anchors))
    assert [value[0] for value in values] == ['Manila'] * 3


def test_scanned_city_assignment_keeps_unpriced_rows_as_block_boundaries():
    anchors = [ColumnAnchor(35, 'CITY / MUNICIPALITY', None, 10, 60),
               ColumnAnchor(85, 'PRODUCT', None, 60, 110),
               ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160)]
    def row(values, y):
        return [{'text': value, 'x0': x, 'x1': x + 8, 'top': y, 'bottom': y + 4} for value, x in values]
    rows = [row([('Tarlac City', 20), ('DIESEL', 70), ('80.00', 120)], 20),
            row([('RON', 70), ('100', 90)], 40),
            row([('Mexico', 20), ('RON', 70), ('97', 90)], 55),
            row([('RON', 70), ('95', 90), ('65.00', 120)], 100)]
    values = _propagate_block_areas(_assign_page_prices(rows, anchors, preserve_empty_fuels=True))
    assert [area for area, _, prices in values if prices] == ['Tarlac City', 'Mexico']
    assert [fuel for _, fuel, prices in values if not prices] == ['RON 100', 'RON 97']


def test_continuation_header_requires_matching_physical_column_boundaries():
    previous = [ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160),
                ColumnAnchor(185, 'SHELL', 'SHELL', 160, 210)]
    marker = {'table_columns': [110.5, 160.5, 210.5], 'recognized_headers': 0}
    assert len(_scanned_continuation_header([marker], previous)) == 2
    assert _scanned_continuation_header([{**marker, 'table_columns': [90, 140, 190]}], previous) == []
    assert _scanned_continuation_header([{**marker, 'recognized_headers': 1}], previous) == []


def test_partial_repeated_header_requires_matching_company_and_full_grid():
    previous = [ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160),
                ColumnAnchor(185, 'SHELL', 'SHELL', 160, 210)]
    marker = {'table_columns': [110.5, 160.5, 210.5], 'recognized_headers': 1,
              'recognized_header_cells': [{'company': 'SHELL', 'left': 160.5, 'right': 210.5}]}
    assert len(_scanned_continuation_header([marker], previous)) == 2
    assert _scanned_continuation_header([{**marker, 'recognized_header_cells': [
        {'company': 'PETRON', 'left': 160.5, 'right': 210.5}]}], previous) == []
    assert _scanned_continuation_header([{**marker, 'table_columns': [90, 140, 190]}], previous) == []


def test_continuation_allows_small_uniform_scan_translation_but_not_changed_columns():
    previous = [ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160),
                ColumnAnchor(185, 'SHELL', 'SHELL', 160, 210)]
    marker = {'table_columns': [113.4, 163.4, 213.4], 'recognized_headers': 0}
    assert len(_scanned_continuation_header([marker], previous)) == 2
    assert _scanned_continuation_header([{**marker, 'table_columns': [110, 164, 210]}], previous) == []
    assert _scanned_continuation_header([{**marker, 'table_columns': [120, 170, 220]}], previous) == []


def test_current_partial_header_can_identify_previously_unknown_cell_without_guessing():
    previous = [ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160),
                ColumnAnchor(185, 'UNKNOWN', None, 160, 210)]
    marker = {'table_columns': [110, 160, 210], 'recognized_headers': 1,
              'recognized_header_cells': [{'company': 'CALTEX', 'left': 160, 'right': 210}]}
    assert [w['text'] for w in _scanned_continuation_header([marker], previous)] == ['PETRON', 'CALTEX']
    assert previous[1].company is None


def test_continuation_ignores_trailing_margin_cell_but_never_a_missing_brand_column():
    previous = [ColumnAnchor(135, 'PETRON', 'PETRON', 110, 160),
                ColumnAnchor(185, 'SHELL', 'SHELL', 160, 210),
                ColumnAnchor(235, 'UNKNOWN', None, 210, 260)]
    marker = {'table_columns': [110, 160, 210], 'recognized_headers': 0}
    assert len(_scanned_continuation_header([marker], previous)) == 2
    previous[2] = ColumnAnchor(235, 'CALTEX', 'CALTEX', 210, 260)
    assert _scanned_continuation_header([marker], previous) == []

# x positions copied from a real NCR bulletin's header row.
HEADER = [
    ("AREA", 55.0),
    ("PRODUCT", 94.0),
    ("PETRON", 142.3),
    ("SHELL", 193.6),
    ("CALTEX", 238.1),
    ("PHOENIX", 283.1),
    ("TOTAL", 329.6),
    ("FLYING", 368.1),
    ("V", 388.0),
    ("UNIOIL", 413.0),
    ("SEAOIL", 454.3),
    ("PTT", 500.7),
    ("INDEPENDENT", 529.5),
    ("OVERALL", 580.9),
    ("RANGE", 606.4),
]


def _words(cells: list[tuple[str, float]], top: float) -> list[dict]:
    return [
        {"text": text, "x0": x, "x1": x + 12.0, "top": top, "bottom": top + 8.0}
        for text, x in cells
    ]


@pytest.fixture
def anchors():
    rows = _cluster_words_into_rows(_words(HEADER, 123.8))
    found = _find_header_anchors(rows)
    assert found is not None
    return found


def test_header_row_yields_brand_columns_in_page_order(anchors) -> None:
    assert detect_company_columns(anchors) == [
        "PETRON",
        "SHELL",
        "CALTEX",
        "PHOENIX",
        "TOTAL",
        "FLYING V",
        "UNIOIL",
        "SEAOIL",
        "PTT",
    ]


def test_low_and_high_of_a_pair_both_land_on_their_own_brand(anchors) -> None:
    """DOE prints two prices per brand, straddling the header rather than under it."""
    row = _words(
        [
            ("RON", 87.0),
            ("97", 100.0),
            ("95.00", 183.5),
            ("95.60", 206.5),
            ("70.79", 446.5),
            ("80.39", 467.4),
        ],
        147.7,
    )

    area, fuel, by_company = _assign_prices_by_column(row, anchors)

    assert area == ""
    assert fuel == "RON 97"
    assert by_company == {"SHELL": [95.00, 95.60], "SEAOIL": [70.79, 80.39]}


def test_absent_brands_get_no_prices(anchors) -> None:
    """A brand with no station in an area is simply missing from the row."""
    row = _words(
        [
            ("DIESEL", 87.0),
            ("86.10", 134.0),
            ("90.10", 160.0),
            ("85.10", 363.0),
            ("86.10", 384.0),
        ],
        175.1,
    )

    _, _, by_company = _assign_prices_by_column(row, anchors)

    assert by_company == {"PETRON": [86.10, 90.10], "FLYING V": [85.10, 86.10]}


def test_independent_and_overall_range_columns_are_not_brands(anchors) -> None:
    row = _words(
        [
            ("DIESEL", 87.0),
            ("77.00", 530.0),
            ("87.60", 551.0),
            ("77.00", 579.0),
            ("-", 603.0),
            ("90.64", 615.0),
        ],
        175.1,
    )

    _, _, by_company = _assign_prices_by_column(row, anchors)

    assert by_company == {}


def test_area_name_sharing_the_row_still_resolves_the_fuel(anchors) -> None:
    row = _words(
        [
            ("Caloocan", 46.0),
            ("City", 70.0),
            ("RON", 87.0),
            ("91", 100.0),
            ("72.80", 134.0),
            ("77.20", 160.0),
        ],
        164.5,
    )

    area, fuel, by_company = _assign_prices_by_column(row, anchors)

    assert area == "Caloocan City"
    assert fuel == "RON 91"
    assert by_company == {"PETRON": [72.80, 77.20]}


def test_summary_block_below_the_table_is_ignored(anchors) -> None:
    """The prevailing-price summary repeats fuel names under unrelated columns.

    Its "Overall Range" and "Common Price" values sit near the Total and Flying V
    columns, so reading this row would file region-wide figures under those brands.
    """
    row = _words([("Diesel", 226.0), ("77.00", 309.0), ("97.50", 352.0), ("90.30", 404.0)], 464.9)

    assert _assign_prices_by_column(row, anchors) is None


def test_words_a_hair_apart_vertically_form_one_row() -> None:
    """A product label and its prices are not always on the same text line."""
    words = _words([("DIESEL", 87.0)], 175.1) + _words([("86.10", 134.0)], 176.8)

    rows = _cluster_words_into_rows(words)

    assert len(rows) == 1
    assert [w["text"] for w in rows[0]] == ["DIESEL", "86.10"]


def test_unmapped_glyphs_reject_the_bulletin() -> None:
    text = "RON 95 93.26 " + "(cid:9) " * 6

    with pytest.raises(BulletinNotMachineReadable, match="unmapped glyphs"):
        _reject_corrupt_text_layer("scan.pdf", text)


def test_smeared_digits_reject_the_bulletin() -> None:
    """A bad text layer turns one 87.48 cell into "87.488 7.48"."""
    text = " ".join(f"8{n}.4{n}8" for n in range(10)) + " " + " ".join(
        f"7{n}.50" for n in range(15)
    )

    with pytest.raises(BulletinNotMachineReadable, match="more than two decimals"):
        _reject_corrupt_text_layer("scan.pdf", text)


def test_clean_prices_pass_the_text_layer_check() -> None:
    text = " ".join(f"8{n}.40 9{n}.60" for n in range(15))

    _reject_corrupt_text_layer("good.pdf", text)


def test_diesel_plus_line_is_not_classified_as_diesel() -> None:
    """Prefix matching must prefer DIESEL PLUS over DIESEL (text fallback path)."""
    fuel, prices = _parse_fuel_line(
        "DIESEL PLUS 60.10 60.10 65.40 69.45 60.10 69.45 61.00"
    )
    assert fuel == "DIESEL PLUS"
    assert prices[0] == 60.10

    fuel_plain, _ = _parse_fuel_line(
        "DIESEL 53.60 57.10 56.45 58.24 60.19 54.75 51.05"
    )
    assert fuel_plain == "DIESEL"


def test_ron_91_line_parses() -> None:
    fuel, prices = _parse_fuel_line(
        "RON 91 56.20 61.80 58.75 61.85 62.40 56.30 53.20"
    )
    assert fuel == "RON 91"
    assert len(prices) >= 3


def test_missing_core_fuels_when_siblings_present() -> None:
    prices = [
        ParsedPrice(company="Petron", fuel_type_code="RON_95", price_per_liter=60.0),
        ParsedPrice(company="Petron", fuel_type_code="DIESEL", price_per_liter=55.0),
    ]
    assert missing_core_fuels(prices) == ["RON_91", "DIESEL_PLUS"]


def test_missing_core_fuels_empty_when_both_present() -> None:
    prices = [
        ParsedPrice(company="Petron", fuel_type_code="RON_91", price_per_liter=58.0),
        ParsedPrice(company="Shell", fuel_type_code="DIESEL_PLUS", price_per_liter=62.0),
        ParsedPrice(company="Petron", fuel_type_code="DIESEL", price_per_liter=55.0),
    ]
    assert missing_core_fuels(prices) == []


@pytest.mark.parametrize(
    "label,area,fuel",
    [
        ("BAGUIO CITY RON 91", "BAGUIO CITY", "RON 91"),
        ("BAGUIO CITY RON91", "BAGUIO CITY", "RON 91"),
        ("BAGUIO CITY RON 9l", "BAGUIO CITY", "RON 91"),
        ("BAGUIO CITY RON 9I", "BAGUIO CITY", "RON 91"),
        ("BANGUED CITY DIESEL PLUS", "BANGUED CITY", "DIESEL PLUS"),
        ("BANGUED CITY DIESELPLUS", "BANGUED CITY", "DIESEL PLUS"),
        ("BANGUED CITY DIESEL +", "BANGUED CITY", "DIESEL PLUS"),
        ("RON 91", "", "RON 91"),
        ("DIESEL PLUS", "", "DIESEL PLUS"),
        ("LUNA DIESEL", "LUNA", "DIESEL"),
    ],
)
def test_ocr_fuel_label_aliases(label: str, area: str, fuel: str) -> None:
    assert _match_fuel_label(label) == (area, fuel)


def test_diesel_plus_not_swallowed_by_diesel_alias() -> None:
    assert _match_fuel_label("BAGUIO CITY DIESEL PLUS") == ("BAGUIO CITY", "DIESEL PLUS")
    assert _parse_fuel_line("DIESELPLUS 104.20 104.20 108.60 106.70 104.20 108.60")[0] == (
        "DIESEL PLUS"
    )


def test_north_luzon_city_prefixed_ron_91_line() -> None:
    """Scanned NL bulletins print province/city before the product on the same line."""
    fuel, prices = _parse_fuel_line(
        "ABRA BANGUED CITY RON 91 90.50 90.50 90.50 90.50 90.50 90.50"
    )
    assert fuel == "RON 91"
    assert prices[0] == 90.50


def test_north_luzon_fallback_preserves_city_area() -> None:
    area, fuel, prices = _parse_fuel_line_with_area(
        "ILOCOS NORTE BATAC CITY RON 91 90.50 90.50 90.50 90.50 90.50 90.50"
    )

    assert area == "Batac City"
    assert fuel == "RON 91"
    assert prices[0] == 90.50


def test_north_luzon_fallback_preserves_municipality_area() -> None:
    area, fuel, prices = _parse_fuel_line_with_area(
        "PANGASINAN ROSALES RON 95 91.20 91.20 91.20 91.20 91.20 91.20"
    )

    assert area == "Rosales"
    assert fuel == "RON 95"
    assert prices[0] == 91.20


def test_north_luzon_city_prefixed_diesel_plus_line() -> None:
    fuel, prices = _parse_fuel_line(
        "BENGUET BAGUIO CITY DIESEL PLUS 104.20 104.20 108.60 108.60 106.70 104.20"
    )
    assert fuel == "DIESEL PLUS"
    assert 104.20 in prices
