from app.retrieval import MIN_RELEVANCE_SCORE, retrieve_chunks


class MockCollection:
    def __init__(self, results):
        self.results = results

    def aggregate(self, pipeline):
        return iter(self.results)


def test_retrieve_chunks_filters_low_scores():
    collection = MockCollection([
        {
            "documentId": "01-project-overview",
            "sourceFile": "01. project_overview.pdf",
            "pageNumber": 1,
            "chunkIndex": 0,
            "text": "Wanderlust supports solo travel.",
            "score": MIN_RELEVANCE_SCORE,
        },
        {
            "documentId": "01-project-overview",
            "sourceFile": "01. project_overview.pdf",
            "pageNumber": 2,
            "chunkIndex": 1,
            "text": "This chunk is unrelated.",
            "score": 0.20,
        },
    ])

    chunks = retrieve_chunks(collection, [0.1] * 384)

    assert len(chunks) == 1
    assert chunks[0]["sourceFile"] == "01. project_overview.pdf"


def test_retrieve_chunks_deduplicates_repeated_text():
    repeated = {
        "documentId": "04-room-share",
        "sourceFile": "04. room_share.pdf",
        "pageNumber": 3,
        "chunkIndex": 0,
        "text": "Room sharing allows travelers to split a stay.",
        "score": 0.80,
    }
    collection = MockCollection([repeated, dict(repeated, pageNumber=4, chunkIndex=1)])

    chunks = retrieve_chunks(collection, [0.1] * 384)

    assert len(chunks) == 1


def test_retrieve_chunks_preserves_distinct_text_after_shared_prefix():
    prefix = "Shared policy context. " * 18
    collection = MockCollection([
        {"text": prefix + "Individual reservations", "score": 0.8},
        {"text": prefix + "Shared reservations", "score": 0.8},
    ])

    assert len(retrieve_chunks(collection, [0.1] * 384)) == 2



def test_retrieve_chunks_excludes_admin_guide_for_public_audience():
    collection = MockCollection([
        {
            "documentId": "11-admin-guide",
            "sourceFile": "11. admin_guide.pdf",
            "audience": "admin",
            "pageNumber": 1,
            "chunkIndex": 0,
            "text": "Internal admin moderation and webhook rules.",
            "score": 0.91,
        },
        {
            "documentId": "02-user-manual",
            "sourceFile": "02. user_manual.pdf",
            "audience": "public",
            "pageNumber": 1,
            "chunkIndex": 0,
            "text": "Travelers can book stays and cancel from My Bookings.",
            "score": 0.85,
        },
    ])

    public_chunks = retrieve_chunks(collection, [0.1] * 384, audience="public")
    assert len(public_chunks) == 1
    assert public_chunks[0]["sourceFile"] == "02. user_manual.pdf"

    admin_chunks = retrieve_chunks(collection, [0.1] * 384, audience="admin")
    assert len(admin_chunks) == 2
