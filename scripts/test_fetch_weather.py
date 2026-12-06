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


def hourly(vals, start="2026-12-04 00:00"):
    """Build an hourly [{"t","v"}] series; stamps are station-local (MST)."""
    from datetime import timedelta as _td

    t0 = datetime.strptime(start, "%Y-%m-%d %H:%M")
    return [{"t": (t0 + _td(hours=i)).strftime("%Y-%m-%d %H:%M"), "v": v}
            for i, v in enumerate(vals)]


# 2026-12-04 14:30 MST == 21:30 UTC, just after the Bogus arm-caking spike.
NOW = datetime(2026, 12, 4, 21, 30, tzinfo=timezone.utc)


class HourlyWindowTests(unittest.TestCase):
    def test_end_is_tomorrow_to_include_today(self):
        begin, end = fw.hourly_window(datetime(2026, 12, 4, 21, 30, tzinfo=timezone.utc))
        self.assertEqual((begin, end), ("2026-12-01", "2026-12-05"))


class TimezoneTests(unittest.TestCase):
    def test_awdb_stamps_are_mountain_not_utc(self):
        s = [{"t": "2026-12-04 13:00", "v": 14}]  # 13:00 MST == 20:00 UTC
        self.assertEqual(
            fw.value_at_or_before(s, datetime(2026, 12, 4, 21, 0, tzinfo=timezone.utc)), 14)
        self.assertIsNone(
            fw.value_at_or_before(s, datetime(2026, 12, 4, 19, 0, tzinfo=timezone.utc)))


class DespikeTests(unittest.TestCase):
    def test_positive_spike_carries_forward(self):
        vals = [p["v"] for p in fw.despike_snwd(hourly([12, 12, 23, 22, 14]))]
        self.assertEqual(vals, [12, 12, 12, 12, 14])

    def test_negative_spike_carries_forward(self):
        vals = [p["v"] for p in fw.despike_snwd(hourly([12, 2, 12]))]
        self.assertEqual(vals, [12, 12, 12])

    def test_real_rise_untouched(self):
        vals = [p["v"] for p in fw.despike_snwd(hourly([10, 11, 12, 14]))]
        self.assertEqual(vals, [10, 11, 12, 14])


class AccumulateTests(unittest.TestCase):
    def test_dither_scores_zero(self):
        self.assertEqual(fw.accumulate(hourly([10, 11, 10, 11, 10]), 24, NOW), 0.0)

    def test_single_pulse(self):
        self.assertEqual(fw.accumulate(hourly([10, 11, 11, 12]), 24, NOW), 2.0)

    def test_settling_cannot_erase(self):
        # Rose 3" then settled 2": storm total is 3, not the 1" net.
        self.assertEqual(fw.accumulate(hourly([10, 13, 11]), 24, NOW), 3.0)

    def test_multi_pulse(self):
        self.assertEqual(fw.accumulate(hourly([10, 14, 11, 15]), 24, NOW), 8.0)

    def test_settle_only_zero(self):
        self.assertEqual(fw.accumulate(hourly([14, 13, 12]), 24, NOW), 0.0)

    def test_empty_is_none(self):
        self.assertIsNone(fw.accumulate([], 24, NOW))

    def test_window_slices_history(self):
        s = hourly([10] * 20 + [12] * 6, start="2026-12-03 12:00")  # +2" this morning
        self.assertEqual(fw.accumulate(s, 24, NOW), 2.0)
        old = hourly([8] * 6 + [10] * 44, start="2026-12-02 00:00")  # rise 2 days ago
        self.assertEqual(fw.accumulate(old, 24, NOW), 0.0)


class SweCapTests(unittest.TestCase):
    """Flickering depth on bare ground with flat SWE must score zero."""

    def test_melt_flicker_capped_to_zero(self):
        snwd = hourly([0, 0, 1, 2, 1, 0, 1, 0, 1, 2, 1, 2, 1, 0, 0, 1],
                      start="2026-12-03 23:00")
        wteq = hourly([0.0] * 31 + [0.1] * 4 + [0.0] * 4, start="2026-12-03 00:00")
        series = {"SNWD": snwd, "WTEQ": wteq, "TOBS": [], "_units": {}}
        with patch.object(fw, "fetch_snotel_station", return_value=series):
            with patch.object(fw, "summarize_snotel_history", return_value=None):
                out = fw.summarize_station(
                    "769:ID:SNTL", "Soldier R.S.", "2026-12-01", "2026-12-05", NOW)
        self.assertEqual(out["snow_24h_in"], 0.0)
        self.assertIsNone(out["density_pct"])

    def test_missing_swe_never_caps(self):
        series = {"SNWD": hourly([10, 11, 12]), "WTEQ": [], "TOBS": [], "_units": {}}
        with patch.object(fw, "fetch_snotel_station", return_value=series):
            with patch.object(fw, "summarize_snotel_history", return_value=None):
                out = fw.summarize_station(
                    "999:ID:SNTL", "No Pillow", "2026-12-01", "2026-12-05", NOW)
        self.assertEqual(out["snow_24h_in"], 2.0)


class CarryForwardTests(unittest.TestCase):
    PREV = {"triplet": "978:ID:SNTL", "label": "Bogus Basin", "error": None,
            "depth_in": 14, "swe_in": 3.1, "temp_f": 29.3,
            "snow_24h_in": 4.0, "snow_48h_in": 4.0,
            "density_pct": 10.0, "slr": 10.0, "history": {"avg_10y_in": 15.1}}

    def test_failed_station_carries_last_good(self):
        cur = {"triplet": "978:ID:SNTL", "label": "Bogus Basin", "error": "boom"}
        out = fw.carry_station(cur, dict(self.PREV))
        self.assertEqual(out["depth_in"], 14)
        self.assertEqual(out["snow_24h_in"], 4.0)
        self.assertTrue(out["stale"])
        self.assertEqual(out["error"], "boom")

    def test_no_prev_stays_null(self):
        cur = {"triplet": "978:ID:SNTL", "label": "Bogus Basin", "error": "boom"}
        self.assertEqual(fw.carry_station(cur, None), cur)

    def test_prev_without_values_stays_null(self):
        cur = {"triplet": "978:ID:SNTL", "label": "Bogus Basin", "error": "boom"}
        prev = {"triplet": "978:ID:SNTL", "error": "older boom", "depth_in": None}
        self.assertEqual(fw.carry_station(cur, prev), cur)

    def test_healthy_station_untouched(self):
        cur = dict(self.PREV)
        self.assertEqual(fw.carry_station(cur, dict(self.PREV)), cur)
        self.assertNotIn("stale", fw.carry_station(cur, dict(self.PREV)))


class StormSummaryTests(unittest.TestCase):
    """End-to-end on the 2026-12-04 Bogus shape: spike + real storm."""

    def test_bogus_storm(self):
        snwd = hourly([12] * 11 + [23, 22, 14], start="2026-12-04 00:00")
        wteq = hourly([2.9] * 36 + [3.0, 3.1], start="2026-12-03 00:00")
        series = {"SNWD": snwd, "WTEQ": wteq, "TOBS": [], "_units": {}}
        with patch.object(fw, "fetch_snotel_station", return_value=series):
            with patch.object(fw, "summarize_snotel_history", return_value=None):
                out = fw.summarize_station(
                    "978:ID:SNTL", "Bogus Basin", "2026-12-01", "2026-12-04", NOW)
        self.assertEqual(out["depth_in"], 14)
        self.assertEqual(out["snow_24h_in"], 2.0)
        self.assertAlmostEqual(out["density_pct"], 10.0)
        self.assertAlmostEqual(out["slr"], 10.0)


if __name__ == "__main__":
    unittest.main()
