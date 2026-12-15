"""Bounded, ordered inference for independent copies of the same detector."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from queue import SimpleQueue


def predict_batches(batches, models, predict):
    """Overlap model calls while preserving frame order and limiting decoded video in RAM."""
    if len(models) == 1:
        for batch in batches:
            yield batch, predict(models[0], batch)
        return

    available = SimpleQueue()
    for model in models:
        available.put(model)

    def run(batch):
        # Never enter a model twice concurrently. A failed extra session is
        # retired and its batch retried on a remaining model.
        while True:
            model = available.get()
            try:
                result = predict(model, batch)
            except Exception:
                if model is models[0]:
                    available.put(model)
                    raise
                print("NOTE Extra detector unavailable. Retrying its frames with fewer workers.", flush=True)
                continue
            available.put(model)
            return result

    pending = deque()
    with ThreadPoolExecutor(max_workers=len(models)) as workers:
        for batch in batches:
            pending.append((batch, workers.submit(run, batch)))
            # One spare batch lets inference continue during colour extraction
            # and JSON writing. Only the caller writes results or reports progress.
            if len(pending) > len(models):
                first, future = pending.popleft()
                yield first, future.result()
        for batch, future in pending:
            yield batch, future.result()
