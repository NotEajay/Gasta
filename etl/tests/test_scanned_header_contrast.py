from pathlib import Path
from unittest.mock import patch

import numpy as np
import pytest

from src.scanned_tables import _read_header_label


@pytest.mark.parametrize('brand', ['SHELL', 'TOTAL', 'JETTI'])
def test_low_contrast_known_brand_is_recovered_without_guessing(brand):
    crop = np.zeros((30, 80, 3), dtype=np.uint8)
    with patch('src.scanned_tables._words', side_effect=[[], [], [{'text': brand}]]) as read:
        assert _read_header_label(crop, Path('/tmp'), 4) == brand
        # The final read uses the actual cell's thresholded monochrome pixels.
        assert read.call_args.args[0].ndim == 2


def test_unknown_contrast_text_does_not_become_a_guessed_brand():
    crop = np.zeros((30, 80, 3), dtype=np.uint8)
    with patch('src.scanned_tables._words', side_effect=[[{'text': 'UNKNOWN'}], [], [{'text': 'SH3LL'}]]):
        assert _read_header_label(crop, Path('/tmp'), 4) == 'UNKNOWN'


def test_readable_brand_with_scan_rule_artifacts_keeps_its_identity():
    with patch('src.scanned_tables._words', return_value=[{'text': '-— SEAOIL'}]) as read:
        assert _read_header_label(np.zeros((30, 80, 3), dtype=np.uint8), Path('/tmp'), 4) == 'SEAOIL'
        assert read.call_count == 1


@pytest.mark.parametrize('label', ['PRODUCT', 'CITY / MUNICIPALITY'])
def test_recovered_structural_header_is_retained_for_area_and_product_boundaries(label):
    with patch('src.scanned_tables._words', side_effect=[[], [], [{'text': label}]]):
        assert _read_header_label(np.zeros((30, 80, 3), dtype=np.uint8), Path('/tmp'), 2) == label


@pytest.mark.parametrize('brand', ['SHELL', 'TOTAL', 'JETTI'])
def test_actual_december_north_luzon_header_cells(brand, tmp_path):
    import cv2
    import shutil
    if not shutil.which('tesseract'):
        pytest.skip('Tesseract is required for the real scanned-header fixture')
    path = Path(__file__).parent / 'fixtures/north_luzon_2026_12_01' / (brand.lower() + '.png')
    crop = cv2.imread(str(path))
    assert crop is not None
    crop = cv2.resize(crop, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
    assert _read_header_label(crop, tmp_path, 4) == brand


def test_short_last_page_table_retains_physical_column_rules():
    import cv2
    from src.scanned_tables import _table_images
    image = np.full((1800, 1600, 3), 255, dtype=np.uint8)
    image[360:445, 100:1500] = [180, 110, 70]
    for x in range(100, 1501, 200):
        cv2.line(image, (x, 360), (x, 480), (0, 0, 0), 3)
    for y in [360, 445, 462, 480]:
        cv2.line(image, (100, y), (1500, y), (0, 0, 0), 3)
    original, _, header, columns = _table_images(image)
    assert header is not None
    assert len(columns) == 8
    # Coordinates belong to the returned deskewed image. Verify both physical
    # divider spacing and dark rules at those coordinates, not pre-rotation x.
    assert all(abs(right - left - 200) < 3 for left, right in zip(columns, columns[1:]))
    middle = sum(header) // 2
    assert all(original[middle, x - 2:x + 3].mean() < 80 for x in columns)


def test_title_rectangle_without_price_columns_is_not_a_table():
    import cv2
    from src.scanned_tables import _table_images
    image = np.full((1800, 1600, 3), 255, dtype=np.uint8)
    cv2.rectangle(image, (100, 360), (1500, 460), (0, 0, 0), 3)
    _, _, header, columns = _table_images(image)
    assert header is None
    assert columns == []
