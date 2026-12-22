"""Unit tests for per-knowledge-base sidecar indexes."""

from __future__ import annotations

import gc
import os

import pytest

from octop.infra.knowledge.index import KnowledgeIndex

posix_only = pytest.mark.skipif(
    os.name != "posix", reason="enumerates /proc/self/fd, which only exists on POSIX"
)


def test_index_replaces_document_chunks_and_returns_cosine_top_k(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-1")

    index.replace_doc_chunks(
        "doc-1",
        ["first", "second"],
        [[1.0, 0.0], [0.0, 1.0]],
        metadata=[{"page": 1}, {"page": 2}],
    )
    index.replace_doc_chunks("doc-2", ["third"], [[0.8, 0.2]])

    hits = index.search([1.0, 0.0], k=2)

    assert [hit.text for hit in hits] == ["first", "third"]
    assert hits[0].doc_id == "doc-1"
    assert hits[0].ordinal == 0
    assert hits[0].metadata == {"page": 1}

    index.replace_doc_chunks("doc-1", ["replacement"], [[0.0, 1.0]])
    assert [hit.text for hit in index.search([1.0, 0.0], k=5)] == ["third", "replacement"]

    index.delete_doc("doc-2")
    assert [hit.doc_id for hit in index.search([1.0, 0.0], k=5)] == ["doc-1"]
    assert index.list_doc_chunks("doc-1") == [(0, "replacement")]


def _open_sqlite_fds() -> list[int]:
    """Fds pointing at this test's knowledge dir (main db + -wal + -shm)."""
    fds = []
    for fd in os.listdir("/proc/self/fd"):
        try:
            target = os.readlink(f"/proc/self/fd/{fd}")
        except OSError:
            continue
        if target.endswith("index.sqlite") or target.endswith(
            ("index.sqlite-wal", "index.sqlite-shm")
        ):
            fds.append(int(fd))
    return fds


@posix_only
def test_every_query_path_releases_its_connection(tmp_path, monkeypatch) -> None:
    """Each public method must close its SQLite connection, not leak it.

    ``with sqlite3.connect(...) as conn`` only commits — it never closes, so
    connections survive until the cyclic GC reaches them. A long-lived process
    that keeps retrieving therefore piles up file descriptors until it hits its
    nofile limit. The bound below is deliberately loose: it catches a real leak
    while tolerating a couple of fds the runtime legitimately keeps.
    """
    monkeypatch.setenv("OCTOP_HOME", str(tmp_path))
    index = KnowledgeIndex("kb-leak")

    index.replace_doc_chunks(
        "doc-1",
        ["first", "second", "third"],
        [[1.0, 0.0], [0.0, 1.0], [0.6, 0.6]],
    )

    gc.collect()
    baseline = len(_open_sqlite_fds())

    vector = [1.0, 0.0]
    for _ in range(25):
        index.search(vector, k=3)
        index.list_doc_chunks("doc-1")
        index.read_doc_chunks("doc-1")
        index.delete_doc("doc-2")
        index.replace_doc_chunks("doc-2", ["ephemeral"], [[0.5, 0.5]])
        index.delete_doc("doc-2")

    assert len(_open_sqlite_fds()) - baseline <= 3
