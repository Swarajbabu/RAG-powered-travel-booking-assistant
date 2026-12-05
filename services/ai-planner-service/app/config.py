import os
from pathlib import Path

from dotenv import load_dotenv


SERVICE_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = SERVICE_DIR.parent.parent

load_dotenv(SERVICE_DIR / ".env")
load_dotenv(PROJECT_ROOT / ".env")

PLANNER_SERVICE_SECRET = os.getenv("PLANNER_SERVICE_SECRET")
PLANNER_PROGRESS_CALLBACK_URL = os.getenv("PLANNER_PROGRESS_CALLBACK_URL")
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
GROQ_MODEL = os.getenv("PLANNER_GROQ_MODEL", "openai/gpt-oss-20b")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
MAP_TOKEN = os.getenv("MAP_TOKEN")
