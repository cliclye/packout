"""Run with python3 test/detector_batches_test.py. No AI packages needed."""
import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src/resources/ai"))
from detector_batches import predict_batches


class DetectorBatchesTest(unittest.TestCase):
    def test_bounded_ordered_output(self):
        done = threading.Event()
        consumed = []
        locks = [threading.Lock(), threading.Lock()]

        def source():
            for i in range(19):
                consumed.append(i)
                yield i

        def predict(lock, i):
            self.assertTrue(lock.acquire(blocking=False))
            try:
                if i == 0:
                    self.assertTrue(done.wait(2))
                if i == 1:
                    done.set()
                return i * 2
            finally:
                lock.release()

        output = predict_batches(source(), locks, predict)
        self.assertEqual(next(output), (0, 0))
        self.assertEqual(consumed, [0, 1, 2])
        self.assertEqual(list(output), [(i, 2 * i) for i in range(1, 19)])

    def test_empty_and_partial_batches(self):
        for models in [[1], [1, 2]]:
            for batches in [[], [[1]], [[1, 2], [3, 4], [5]]]:
                self.assertEqual(list(predict_batches(batches, models, lambda _, b: b)), [(b, b) for b in batches])

    def test_failed_extra_retries_without_dropping_or_repeating_frames(self):
        attempts = []

        def predict(model, i):
            if model == 'extra':
                attempts.append(i)
                raise RuntimeError('out of memory')
            return i

        self.assertEqual(list(predict_batches(range(10), ['primary', 'extra'], predict)), [(i, i) for i in range(10)])
        self.assertEqual(len(attempts), 1)

    def test_primary_failure_is_reported(self):
        def predict(model, i):
            raise RuntimeError('model error')

        for models in [[1], [1, 2]]:
            with self.assertRaisesRegex(RuntimeError, 'model error'):
                list(predict_batches([1, 2, 3], models, predict))


if __name__ == '__main__':
    unittest.main()
