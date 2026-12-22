import respx
import httpx
from novacortex import NovaCortexClient
from .conftest import MOCK_URL, MOCK_TOKEN

UPLOAD_RESPONSE = {
    "success": True,
    "document": {
        "id": "doc-1",
        "filename": "notes.txt",
        "mimeType": "text/plain",
        "size": 12,
        "namespace": "default",
        "uploadedAt": "2026-04-19T00:00:00Z",
    },
    "memoriesCreated": 0,
}


@respx.mock
def test_knowledge_upload_mime_type(tmp_path):
    file_path = tmp_path / "notes.txt"
    file_path.write_text("hello world", encoding="utf-8")
    respx.post(f"{MOCK_URL}/knowledge/upload").mock(return_value=httpx.Response(200, json=UPLOAD_RESPONSE))
    with NovaCortexClient(MOCK_URL, MOCK_TOKEN) as client:
        result = client.knowledge.upload(file_path)
    assert result.document.mimeType == "text/plain"
    assert result.document.filename == "notes.txt"