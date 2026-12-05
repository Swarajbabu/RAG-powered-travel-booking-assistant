from threading import Lock

from .config import EMBEDDING_MODEL


_model = None
_model_lock = Lock()


def get_embedding_model():
    global _model

    with _model_lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer

            _model = SentenceTransformer(EMBEDDING_MODEL)

    return _model


def generate_embedding(text):
    if not text or not text.strip():
        raise ValueError("Cannot generate an embedding for empty text.")

    model = get_embedding_model()
    embedding = model.encode(
        text,
        normalize_embeddings=True,
    )

    return embedding.tolist()
