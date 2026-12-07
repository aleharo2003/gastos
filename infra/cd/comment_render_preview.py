"""Publish a verified Render static preview link for a successful same-repo PR CI."""
import json
import os
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener


SHA = re.compile(r"[0-9a-f]{40}\Z")
MARKER = "<!-- piggo-render-static-preview -->"
GITHUB_BOT_ID = 41898282


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request_json(url, *, headers=None, method="GET", payload=None, limit=2_000_000, timeout=10):
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        headers = {"Content-Type": "application/json", **(headers or {})}
    request = Request(url, data=data, method=method, headers=headers or {})
    with build_opener(NoRedirect()).open(request, timeout=timeout) as response:
        if response.headers.get_content_type() != "application/json":
            raise ValueError("Se esperaba una respuesta JSON")
        body = response.read(limit + 1)
        if len(body) > limit:
            raise ValueError("Respuesta JSON demasiado grande")
        return json.loads(body)


def eligible_run(event, repo):
    run = event.get("workflow_run") or {}
    sha = run.get("head_sha") or ""
    head_repo = (run.get("head_repository") or {}).get("full_name") or ""
    if (run.get("event"), run.get("conclusion")) != ("pull_request", "success"):
        return None
    if head_repo.casefold() != repo.casefold() or not SHA.fullmatch(sha):
        return None
    linked = run.get("pull_requests") or []
    number = linked[0].get("number") if len(linked) == 1 else None
    if type(number) is int and number > 0:
        return number, sha
    return None


def allowed_origin(value, number):
    if not isinstance(value, str):
        return None
    first = f"pr-{number}-gastos-test-web"
    second = f"gastos-test-web-pr-{number}"
    # Allow the documented Render PR hostname and its service-first form. Reject paths,
    # credentials, ports, queries, fragments, other services and all other domains.
    if value in (f"https://{first}.onrender.com", f"https://{first}.onrender.com/",
                 f"https://{second}.onrender.com", f"https://{second}.onrender.com/"):
        return value.rstrip("/")
    return None


def preview_url(api, check, sha, number):
    deployments = api("/deployments", query={"sha": sha, "per_page": 100})
    for deployment in deployments:
        if deployment.get("sha") != sha:
            continue
        deployment_id = deployment.get("id")
        if type(deployment_id) is not int or deployment_id <= 0:
            continue
        statuses = api(f"/deployments/{deployment_id}/statuses", query={"per_page": 1})
        if not statuses or statuses[0].get("state") != "success":
            continue
        status = statuses[0]
        for candidate in (status.get("environment_url"), status.get("target_url")):
            url = allowed_origin(candidate, number)
            if url and check(url, sha):
                return url
    return None


def version_matches(url, sha):
    try:
        actual = request_json(
            f"{url}/version.json?{urlencode({'commit': sha})}",
            headers={"Cache-Control": "no-cache"},
            limit=1024,
            timeout=5,
        )
    except (HTTPError, URLError, OSError, ValueError):
        return False
    return actual == {"commit": sha}


def still_current(api, number, sha, repo):
    pr = api(f"/pulls/{number}")
    head = pr.get("head") or {}
    base = pr.get("base") or {}
    head_repo = (head.get("repo") or {}).get("full_name") or ""
    return (pr.get("state") == "open" and base.get("ref") == "main"
            and head.get("sha") == sha and head_repo.casefold() == repo.casefold())


def find_own_comment(api, number):
    page = 1
    while True:
        comments = api(f"/issues/{number}/comments", query={"per_page": 100, "page": page})
        for comment in comments:
            actor = comment.get("user") or {}
            comment_id = comment.get("id")
            if (actor.get("id") == GITHUB_BOT_ID and type(comment_id) is int
                    and comment_id > 0 and (comment.get("body") or "").startswith(MARKER + "\n")):
                return comment
        if len(comments) < 100:
            return None
        page += 1


def announce(event, repo, api, *, check=version_matches, pause=time.sleep, attempts=6):
    target = eligible_run(event, repo)
    if not target:
        return "CI no corresponde a un PR de este repositorio."
    number, sha = target
    for attempt in range(attempts):
        if not still_current(api, number, sha, repo):
            return "El PR ya no está abierto en main con el commit aprobado."
        url = preview_url(api, check, sha, number)
        if url is not None:
            break
        if attempt + 1 < attempts:
            pause(20)
    else:
        return "No apareció un preview estático de Render verificado para este commit."
    comment = find_own_comment(api, number)
    body = (f"{MARKER}\n**Preview web de Piggo:** [Abrir en el navegador]({url})\n\n"
            f"CI aprobado y versión publicada verificada: `{sha}`. "
            "Solo frontend: no valida autenticación ni operaciones con el backend. "
            "Render puede publicar nuevos commits en la misma URL.")
    if not still_current(api, number, sha, repo):
        return "El PR avanzó antes de publicar el enlace."
    if comment:
        if comment.get("body") != body:
            api(f"/issues/comments/{comment['id']}", method="PATCH", payload={"body": body})
    else:
        api(f"/issues/{number}/comments", method="POST", payload={"body": body})
    return "Enlace de preview verificado en el PR."


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    api_base = os.environ["GITHUB_API_URL"]
    token = os.environ["GH_TOKEN"]
    with open(os.environ["GITHUB_EVENT_PATH"], encoding="utf-8") as source:
        event = json.load(source)

    def api(path, *, query=None, method="GET", payload=None):
        suffix = f"?{urlencode(query)}" if query else ""
        return request_json(
            f"{api_base}/repos/{repo}{path}{suffix}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                     "X-GitHub-Api-Version": "2022-11-28"},
            method=method, payload=payload,
        )

    print(announce(event, repo, api))


if __name__ == "__main__":
    try:
        main()
    except (HTTPError, URLError, OSError, ValueError) as exc:
        # Keep token, response bodies and data controlled by a provider out of logs.
        print(f"No se pudo verificar el preview: {type(exc).__name__}", file=sys.stderr)
        raise SystemExit(1) from None
