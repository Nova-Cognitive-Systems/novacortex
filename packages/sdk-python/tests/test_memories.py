import pytest
import respx
import httpx
from novacortex import NovaCortexClient
from .conftest import MOCK_URL, MOCK_TOKEN, MEMORY_FIXTURE


@respx.mock
def test_create_memory():
    respx.post(f"{MOCK_URL}/memories").mock(return_value=httpx.Response(201, json=MEMORY_FIXTURE))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        memory = client.memories.create("Test memory content")
    assert memory.id.id == "mem_abc123"
    assert memory.content == "Test memory content"


@respx.mock
def test_get_memory():
    respx.get(f"{MOCK_URL}/memories/default/mem_abc123").mock(
        return_value=httpx.Response(200, json=MEMORY_FIXTURE)
    )
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        memory = client.memories.get("mem_abc123")
    assert memory.memoryType == "semantic"


@respx.mock
def test_list_memories_shell_shape():
    payload = {"data": [MEMORY_FIXTURE], "count": 1, "total": 1, "limit": 20, "offset": 0}
    route = respx.get(f"{MOCK_URL}/memories").mock(return_value=httpx.Response(200, json=payload))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        result = client.memories.list()
    assert result.count == 1
    assert result.offset == 0
    assert result.data[0].id.id == "mem_abc123"
    assert route.calls[0].request.url.params["offset"] == "0"


@respx.mock
def test_list_pagination_sends_offset():
    page1 = {"data": [MEMORY_FIXTURE], "count": 1, "total": 3, "limit": 1, "offset": 0}
    page2 = {"data": [MEMORY_FIXTURE], "count": 1, "total": 3, "limit": 1, "offset": 1}
    route = respx.get(f"{MOCK_URL}/memories").mock(
        side_effect=[
            httpx.Response(200, json=page1),
            httpx.Response(200, json=page2),
        ]
    )
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        r1 = client.memories.list(limit=1, page=1)
        r2 = client.memories.list(limit=1, page=2)
    assert r1.offset == 0
    assert r2.offset == 1
    assert route.calls[0].request.url.params["offset"] == "0"
    assert route.calls[1].request.url.params["offset"] == "1"


@respx.mock
def test_list_tags_repeated_query_params():
    payload = {"data": [], "count": 0, "total": 0, "limit": 20, "offset": 0}
    route = respx.get(f"{MOCK_URL}/memories").mock(return_value=httpx.Response(200, json=payload))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        client.memories.list(tags=["alpha", "beta"])
    multi = route.calls[0].request.url.params.multi_items()
    tag_vals = [v for k, v in multi if k == "tags"]
    assert tag_vals == ["alpha", "beta"]


@respx.mock
def test_similar_memories():
    payload = {"data": [{"memory": MEMORY_FIXTURE, "score": 0.9}], "count": 1, "mode": "semantic"}
    respx.post(f"{MOCK_URL}/search").mock(return_value=httpx.Response(200, json=payload))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        result = client.memories.similar("test query")
    assert result.count == 1


@respx.mock
def test_delete_memory():
    respx.delete(f"{MOCK_URL}/memories/default/mem_abc123").mock(return_value=httpx.Response(204))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        result = client.memories.delete("mem_abc123")
    assert result is None