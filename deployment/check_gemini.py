"""Smoke-test Gemini with synthetic text only; never reads private PDFs or account data."""
import json
from uuid import uuid4

from backend.app.auth.security import AuthError
from backend.app.config import ConfigurationError, load_settings
from backend.app.generator.gemini import GeminiGenerator
from backend.app.generator.prompt import build_prompt
from backend.app.generator.schemas import GenerateRequest
from backend.app.verifier.client import LocalVerifier


def main():
    try:
        settings = load_settings()
        if settings.generator_mode != "gemini" or settings.verifier_mode != "gemini":
            print("Configure both Gemini roles first with Configure-Gemini.cmd.")
            return 1
        generator, verifier = GeminiGenerator(settings), LocalVerifier(settings)
        print("Step 1/3: checking key and model metadata access...", flush=True)
        generator.inspect()
        verifier.inspect()
        print("Step 2/3: generating a synthetic question...", flush=True)
        text = "In a relational database, normalization organizes tables to reduce redundant data. A primary key uniquely identifies each row. A foreign key references a key in another table and helps maintain referential integrity."
        payload = GenerateRequest(material_ids=[uuid4()],topic="Database normalization",idempotency_key=uuid4())
        prompt, sources, size = build_prompt(payload,[{"citation":"S1","excerpt":text}],settings.gemini_context_tokens,settings.gemini_output_tokens,provider="gemini")
        generated, metadata = generator.generate(prompt,size)
        if generated.question is None:
            print("Gemini returned insufficient evidence for the synthetic smoke test.")
            return 1
        question = generated.question
        if question.citation != "S1" or question.evidence_quote not in text:
            print("Generated synthetic evidence did not match the supplied source.")
            return 1
        print("Step 3/3: verifying the answer, then reviewing question quality (two API calls)...", flush=True)
        blind, critique, evidence = verifier.review({**question.model_dump(),"difficulty":"easy","source":sources[0]})
        passed = blind.answerable and blind.selected_option == question.correct_option and all(
            value=="acceptable" for value in critique.model_dump(exclude={"reason"}).values())
        print(json.dumps({"synthetic_test":"passed" if passed else "review_did_not_pass", "generator_requested":settings.generator_model,
            "generator_resolved":metadata.get("resolved_model"),"verifier_requested":settings.verifier_model,
            "verifier_resolved":evidence["blind"].get("resolved_model"),"private_data_sent":False,"database_records_created":False},indent=2))
        return 0 if passed else 2
    except (AuthError,ConfigurationError) as error:
        print(error.code if isinstance(error,AuthError) else str(error))
        if isinstance(error, AuthError):
            if error.code.endswith("_TIMEOUT"):
                print("Google did not respond within the configured timeout. The full AI check has NOT passed. Wait before retrying Check-Gemini.cmd; another check uses API quota.")
            elif error.code.endswith("_OVERLOADED"):
                print("Google reports that the model is temporarily unavailable or overloaded. The full AI check has NOT passed. Wait before retrying; replacing the API key will not fix this service error.")
            elif error.code.endswith("_SERVICE_ERROR"):
                print("The AI service returned an error. The full AI check has NOT passed. Wait before retrying; if it persists, check Google's service status and troubleshooting guide.")
            elif error.code.endswith("_RATE_LIMITED"):
                print("Check this project's quota in Google AI Studio and wait before retrying. Creating another key in the same project does not add quota.")
        return 1


if __name__=="__main__":
    raise SystemExit(main())
