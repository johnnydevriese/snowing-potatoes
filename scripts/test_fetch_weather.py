#!/usr/bin/env python3
"""Regression tests for fetch_weather.py SNOTEL handling.

Stdlib unittest, no network (get_json / fetch_snotel_station are mocked).
Run:  python scripts/test_fetch_weather.py
"""
from __future__ import annotations

import unittest
from datetime import datetime, timezone
from unittest.mock import patch

import fetch_weather as fw

GOOD_PAYLOAD = [
    {
        "stationTriplet": "978:ID:SNTL",
        "data": [
            {
                "stationElement": {"elementCode": "SNWD", "storedUnitCode": "in"},
                "values": [
                    {"date": "2026-12-01 00:00", "value": 8},
                    {"date": "2026-12-02 00:00", "value": 10},
                ],
            },
            {
                "stationElement": {"elementCode": "WTEQ", "storedUnitCode": "in"},
                "values": [
                    {"date": "2026-12-01 00:00", "value": 2.0},
                    {"date": "2026-12-02 00:00", "value": 2.7},
                ],
            },
        ],
    }
]


class EmptyPayloadTests(unittest.TestCase):
    """An unknown triplet (AWDB returns []) must surface an error, never silent nulls."""

    @patch.object(fw, "get_json", return_value=[])
    def test_unknown_triplet_raises(self, _mock):
        with self.assertRaises(RuntimeError):
            fw.fetch_snotel_station("000:ID:SNTL", "2026-12-01", "2026-12-04")

    @patch.object(fw, "get_json", return_value=GOOD_PAYLOAD)
    def test_known_station_returns_series(self, _mock):
        s = fw.fetch_snotel_station("978:ID:SNTL", "2026-12-01", "2026-12-04")
        self.assertEqual([p["v"] for p in s["SNWD"]], [8, 10])
        self.assertEqual([p["v"] for p in s["WTEQ"]], [2.0, 2.7])

    @patch.object(
        fw,
        "fetch_snotel_station",
        side_effect=RuntimeError("AWDB returned no data for 846:ID:SNTL"),
    )
    def test_summarize_station_surfaces_error(self, _mock):
        out = fw.summarize_station(
            "846:ID:SNTL",
            "West Branch",
            "2026-12-01",
            "2026-12-04",
            datetime(2026, 12, 4, tzinfo=timezone.utc),
        )
        self.assertIsNotNone(out["error"])
        self.assertNotIn("depth_in", out)


if __name__ == "__main__":
    unittest.main()
