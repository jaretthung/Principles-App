"""history_test.run() returns, byte for byte, what it returned before the library's extensions.

principles.in_sample and learn's scores come from run(): the library may add series kinds and keys only
behind `extended`, never change what run() says about a spec it already accepted (reviewer, 2026-12-02, E).
"""

from golden_history_specs import GOLDEN, dump, outputs


def test_run_output_is_unchanged_for_every_golden_spec():
    assert dump(outputs()) + "\n" == GOLDEN.read_text()
