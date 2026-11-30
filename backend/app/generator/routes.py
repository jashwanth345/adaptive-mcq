from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request

from ..auth.routes import current_user
from ..auth.service import Principal
from .schemas import BatchResume, Draft, DraftPage, GenerateRequest, Readiness
from .service import GeneratorService
from .web_sources import TopicRequest, Research
from .wikipedia import ArticleRequest, SearchResults, PreparedArticle

router = APIRouter(prefix="/api/v1/generator", tags=["Private unverified drafts"])
User = Annotated[Principal, Depends(current_user)]


def service(request: Request):
    return request.app.state.generator


Service = Annotated[GeneratorService, Depends(service)]


@router.get("/status", response_model=Readiness)
def status(principal: User, generator: Service, request: Request):
    result = generator.status()
    result["web_search"] = {"ready": True, "provider": "Wikipedia", "error_code": None}
    return result


@router.post("/web-topic", response_model=Research)
def web_topic(payload: TopicRequest, principal: User, request: Request):
    return request.app.state.web_research.prepare(principal.user["id"], payload)


@router.get("/web-topic/{material_id}", response_model=Research)
def web_topic_sources(material_id: UUID, principal: User, request: Request):
    return request.app.state.web_research.saved(principal.user["id"], material_id)


@router.post("/wiki-search", response_model=SearchResults)
def wikipedia_search(payload: TopicRequest, principal: User, request: Request):
    return request.app.state.wikipedia.search(principal.user["id"], payload)


@router.post("/wiki-topic", response_model=PreparedArticle)
def wikipedia_topic(payload: ArticleRequest, principal: User, request: Request):
    return request.app.state.wikipedia.prepare(principal.user["id"], payload)


@router.get("/wiki-topic/{material_id}", response_model=PreparedArticle)
def wikipedia_sources(material_id: UUID, principal: User, request: Request):
    return request.app.state.wikipedia.saved(principal.user["id"], material_id)


@router.post("/drafts", response_model=Draft)
def generate(payload: GenerateRequest, principal: User, generator: Service):
    return generator.generate(principal.user["id"], payload)


@router.get("/drafts", response_model=DraftPage)
def drafts(
    principal: User,
    generator: Service,
    offset: int = Query(0, ge=0, le=100000),
    limit: int = Query(6, ge=1, le=20),
):
    return generator.list(principal.user["id"], offset, limit)


@router.get("/drafts/{version_id}", response_model=Draft)
def draft(version_id: UUID, principal: User, generator: Service):
    return generator.get(principal.user["id"], version_id)


@router.post("/batches/resume", response_model=BatchResume | None)
def resume(payload: GenerateRequest, principal: User, generator: Service):
    return generator.resume_batch(principal.user["id"], payload)
