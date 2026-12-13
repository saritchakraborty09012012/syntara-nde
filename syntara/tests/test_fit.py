"""Tests for syntara.fit (hardware-aware keep-or-requantize decisions)."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from syntara.fit import (QUANT_BPW, FitError, nearest_quant, plan_fit,
                         plan_for_model, quantize)

GB = 1024 ** 3


class PlanFitTest(unittest.TestCase):
    def test_a_model_that_fits_is_left_alone(self):
        plan = plan_fit(4 * GB, 15.3)
        self.assertTrue(plan["fits"])
        self.assertEqual(plan["action"], "keep")
        self.assertIsNone(plan["target_quant"])

    def test_unmeasurable_ram_never_quantizes(self):
        plan = plan_fit(18 * GB, None)
        self.assertIsNone(plan["fits"])
        self.assertEqual(plan["action"], "keep")

    def test_a_too_big_model_gets_the_largest_rung_that_fits(self):
        source = 18 * GB
        plan = plan_fit(source, 15.3, params=27_000_000_000,
                        weight_bytes=int(source * 0.98))
        self.assertFalse(plan["fits"])
        self.assertEqual(plan["action"], "quantize")
        self.assertEqual(plan["target_quant"], "Q2_K")

    def test_choice_moves_down_the_ladder(self):
        source_bytes = 10 * GB
        params = 10_000_000_000
        weight_bytes = int(source_bytes * 0.98)   # ~7.8 bpw source
        # available 8.2 GB -> 5.13 GB usable: Q4 (~6.2) no, Q3 (~5.0) yes
        plan = plan_fit(source_bytes, 8.2, params=params,
                        weight_bytes=weight_bytes)
        self.assertEqual(plan["action"], "quantize")
        self.assertEqual(plan["target_quant"], "Q3_K_M")

    def test_never_proposes_a_same_or_larger_file(self):
        # measured source is already ~Q3: only Q2 may be proposed
        source_bytes = 6 * GB
        params = 8_000_000_000
        weight_bytes = int(source_bytes * 0.98)
        plan = plan_fit(source_bytes, 3.0, params=params,
                        weight_bytes=weight_bytes)
        self.assertEqual(plan["target_quant"], "Q2_K")

    def test_even_the_smallest_rung_may_not_fit(self):
        plan = plan_fit(18 * GB, 4.0, params=27_000_000_000,
                        weight_bytes=int(18 * GB * 0.98))
        self.assertEqual(plan["action"], "too_large")
        self.assertIn("smaller model", plan["reason"])

    def test_zero_bytes_is_rejected(self):
        with self.assertRaises(FitError):
            plan_fit(0, 8.0)

    def test_nearest_quant(self):
        self.assertEqual(nearest_quant(QUANT_BPW["Q4_K_M"]), "Q4_K_M")
        self.assertEqual(nearest_quant(3.7), "Q3_K_M")
        self.assertIsNone(nearest_quant(0))


class QuantizeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)
        self.source = self.dir / "model.gguf"
        self.source.write_bytes(b"GGUF" + b"s" * 4096)
        # Environment-independent: never require the real backend or disk.
        for patcher in (
                mock.patch("syntara.fit.find_quantizer",
                           return_value=self.dir / "llama-quantize.exe"),
                mock.patch("syntara.fit.shutil.disk_usage",
                           return_value=mock.Mock(free=10 * GB))):
            patcher.start()
            self.addCleanup(patcher.stop)

    def _runner(self, into, code=0):
        calls = []

        def runner(argv):
            calls.append(list(argv))
            if into is not None:
                into.write_bytes(b"GGUF" + b"q" * 2048)
            return code

        return runner, calls

    def test_writes_a_verified_sibling_and_leaves_the_source(self):
        runner, calls = self._runner(self.dir / "model-Q3_K_M.gguf")
        result = quantize(self.source, "Q3_K_M", runner=runner, threads=2,
                          max_buffer_mb=64)
        self.assertEqual(Path(result["output"]).name, "model-Q3_K_M.gguf")
        self.assertTrue(self.source.is_file())
        self.assertEqual(len(calls), 1)
        argv = calls[0]
        self.assertIn("--allow-requantize", argv)
        self.assertEqual(argv[argv.index("--max-buffer-size") + 1], "64")
        self.assertEqual(argv[-1], "2")
        self.assertEqual(argv[-2], "Q3_K_M")

    def test_a_failed_run_leaves_no_partial_model(self):
        runner, _ = self._runner(self.dir / "model-Q2_K.gguf", code=1)
        with self.assertRaises(FitError):
            quantize(self.source, "Q2_K", runner=runner)
        self.assertFalse((self.dir / "model-Q2_K.gguf").exists())
        self.assertTrue(self.source.is_file())

    def test_existing_output_is_refused_without_force(self):
        out = self.dir / "model-Q2_K.gguf"
        out.write_bytes(b"GGUF")
        with self.assertRaises(FitError) as ctx:
            quantize(self.source, "Q2_K", runner=lambda argv: 0)
        self.assertIn("already exists", str(ctx.exception))
        # --force allows it, and the source is still untouched
        runner, _ = self._runner(out)
        quantize(self.source, "Q2_K", runner=runner, force=True)
        self.assertTrue(self.source.is_file())

    def test_source_can_never_be_the_output(self):
        with self.assertRaises(FitError) as ctx:
            quantize(self.source, "Q2_K", output=self.source,
                      runner=lambda argv: 0)
        self.assertIn("overwrite the source", str(ctx.exception))

    def test_non_gguf_source_is_refused(self):
        bogus = self.dir / "not-a-model.gguf"
        bogus.write_bytes(b"hello")
        with self.assertRaises(FitError):
            quantize(bogus, "Q2_K", runner=lambda argv: 0)

    def test_unknown_target_is_refused(self):
        with self.assertRaises(FitError):
            quantize(self.source, "Q9_NOPE", runner=lambda argv: 0)

    def test_low_disk_space_is_explained_before_running(self):
        called = []
        with mock.patch("syntara.fit.shutil.disk_usage",
                        return_value=mock.Mock(free=1024)):
            with self.assertRaises(FitError) as ctx:
                quantize(self.source, "Q2_K",
                         runner=lambda argv: called.append(argv) or 0)
        self.assertIn("disk space", str(ctx.exception))
        self.assertEqual(called, [])

    def test_missing_quantizer_is_actionable(self):
        with mock.patch("syntara.fit.find_quantizer", return_value=None):
            with self.assertRaises(FitError) as ctx:
                quantize(self.source, "Q2_K", runner=lambda argv: 0)
        self.assertIn("fetch_llama_cpp", str(ctx.exception))


class PlanForModelTest(unittest.TestCase):
    def test_metadata_drives_the_plan(self):
        from syntara.tests.gguf_fixtures import build_tiny_llama_gguf
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "tiny.gguf"
        build_tiny_llama_gguf(path)
        plan = plan_for_model(path, available_gb=64.0)
        self.assertEqual(plan["action"], "keep")
        self.assertEqual(plan["architecture"], "llama")
        self.assertIsNotNone(plan["params_billion"])

    def test_missing_file_is_actionable(self):
        with self.assertRaises(FitError) as ctx:
            plan_for_model(Path(tempfile.gettempdir()) / "nope.gguf")
        self.assertIn("not found", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
