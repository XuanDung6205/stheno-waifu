import unittest

from scripts.hardware_monitor import _cpu_percent


class HardwareMonitorTests(unittest.TestCase):
    def test_cpu_percent_uses_kernel_and_user_time_deltas(self):
        self.assertAlmostEqual(
            _cpu_percent((100, 200, 300), (110, 260, 340)),
            90.0,
        )

    def test_cpu_percent_requires_two_samples(self):
        self.assertIsNone(_cpu_percent(None, (110, 260, 340)))
