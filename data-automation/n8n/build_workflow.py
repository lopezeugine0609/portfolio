"""Build the importable n8n workflow from ../pipeline.js.

Each "/* ==== n8n:<block> ==== */" section of pipeline.js becomes the body of one
Code node, so the dashboard's demo mode and the n8n workflow run identical logic.

Usage:  python build_workflow.py
Output: lead-pipeline.workflow.json (import it in n8n: Workflows > Import from File)
"""
import json
import re
import uuid
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = (HERE.parent / "pipeline.js").read_text(encoding="utf-8")
OUT = HERE / "lead-pipeline.workflow.json"
WEBHOOK_PATH = "lead-pipeline-metrics"


def block(name: str) -> str:
    match = re.search(
        r"/\* ==== n8n:%s ==== \*/\n(.*?)/\* ==== n8n:end ==== \*/" % re.escape(name),
        SOURCE,
        re.S,
    )
    if not match:
        raise SystemExit(f"block n8n:{name} not found in pipeline.js")
    return match.group(1).strip()


HELPERS = block("helpers")
HEADER = "// Generated from data-automation/pipeline.js by build_workflow.py. Edit pipeline.js, then rebuild.\n\n"


def code(stage_block: str, tail: str) -> str:
    return HEADER + HELPERS + "\n\n" + block(stage_block) + "\n\n" + tail.strip() + "\n"


EXTRACT_TAIL = """
const res = {fn}(Date.now());
return res.rows.map(r => ({{ json: Object.assign(r, {{ _extractMs: res.ms }}) }}));
"""


def node(name, ntype, version, position, parameters, **extra):
    n = {
        "parameters": parameters,
        "id": str(uuid.uuid5(uuid.NAMESPACE_URL, "lead-pipeline/" + name)),
        "name": name,
        "type": ntype,
        "typeVersion": version,
        "position": position,
    }
    n.update(extra)
    return n


def code_node(name, position, js, notes):
    return node(name, "n8n-nodes-base.code", 2, position, {"jsCode": js}, notes=notes, notesInFlow=True)


def sticky(name, position, width, height, color, content):
    return node(name, "n8n-nodes-base.stickyNote", 1, position,
                {"content": content, "width": width, "height": height, "color": color})


W = "Dashboard Poll (Webhook)"
EM = "Extract: Meta Ads Insights"
EG = "Extract: Google Ads Report"
EH = "Extract: GHL CRM Contacts"
M = "Merge Sources"
C = "Clean Data"
T = "Transform Data"
A = "Analyze & Build KPIs"
R = "Respond to Dashboard"

nodes = [
    node(W, "n8n-nodes-base.webhook", 2, [0, 320], {
        "httpMethod": "GET",
        "path": WEBHOOK_PATH,
        "responseMode": "responseNode",
        "options": {"allowedOrigins": "*"},
    }, webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, "lead-pipeline/webhook"))),
    code_node(EM, [280, 120], code("extractMeta", EXTRACT_TAIL.format(fn="extractMetaAds")),
              "Sample data shaped like GET /act_{id}/insights"),
    code_node(EG, [280, 320], code("extractGoogle", EXTRACT_TAIL.format(fn="extractGoogleAds")),
              "Sample data shaped like a GAQL searchStream row"),
    code_node(EH, [280, 520], code("extractGhl", EXTRACT_TAIL.format(fn="extractGhlContacts")),
              "Sample data shaped like GHL /contacts/"),
    node(M, "n8n-nodes-base.merge", 3, [560, 320], {"numberInputs": 3}),
    code_node(C, [800, 320], code("clean", "return [{ json: cleanData($input.all().map(i => i.json)) }];"),
              "Dedupe, normalize, validate, drop test leads"),
    code_node(T, [1040, 320], code("transform", "return [{ json: transformData($input.first().json) }];"),
              "UTM join + campaign and hourly fact tables"),
    code_node(A, [1280, 320], code("analyze", "return [{ json: Object.assign(analyzeData($input.first().json), { source: 'n8n' }) }];"),
              "KPIs, channel/campaign breakdowns, insights"),
    node(R, "n8n-nodes-base.respondToWebhook", 1.1, [1520, 320], {
        "respondWith": "json",
        "responseBody": "={{ $json }}",
        "options": {"responseHeaders": {"entries": [
            {"name": "Access-Control-Allow-Origin", "value": "*"},
            {"name": "Cache-Control", "value": "no-store"},
        ]}},
    }),
    sticky("Note: How it connects", [-60, -220], 520, 280, 7,
           "## Real-time dashboard connection\n"
           "The dashboard polls this webhook every 5-60 s (GET).\n"
           "Each poll runs the full pipeline and returns fresh JSON.\n\n"
           "1. Activate the workflow.\n"
           "2. Copy the **Production URL** from the webhook node.\n"
           "3. Paste it into the dashboard's **Connect n8n** panel."),
    sticky("Note: Going to production", [500, -220], 560, 280, 5,
           "## Swap sample extract nodes for real APIs\n"
           "- **Meta:** HTTP Request `GET graph.facebook.com/v21.0/act_{id}/insights` (Facebook Graph API credential)\n"
           "- **Google Ads:** HTTP Request `POST googleads.googleapis.com/.../googleAds:searchStream` (OAuth2 + developer token)\n"
           "- **GHL:** HighLevel node or HTTP Request `GET services.leadconnectorhq.com/contacts/`\n\n"
           "Keep the output fields the same and the Clean/Transform/Analyze nodes work unchanged."),
    sticky("Note: Stages", [760, 560], 760, 160, 4,
           "**Extract** 3 sources -> **Merge** -> **Clean** (dedupe, emails, E.164 phones, dates, source labels, test leads) -> "
           "**Transform** (UTM lookup join, fact tables) -> **Analyze** (CPL, ROAS, booking rate, anomalies, insights) -> **Respond**"),
]


def link(target, index=0):
    return {"node": target, "type": "main", "index": index}


connections = {
    W: {"main": [[link(EM), link(EG), link(EH)]]},
    EM: {"main": [[link(M, 0)]]},
    EG: {"main": [[link(M, 1)]]},
    EH: {"main": [[link(M, 2)]]},
    M: {"main": [[link(C)]]},
    C: {"main": [[link(T)]]},
    T: {"main": [[link(A)]]},
    A: {"main": [[link(R)]]},
}

workflow = {
    "name": "Lead Pipeline: Ads + CRM to Real-time Dashboard",
    "nodes": nodes,
    "connections": connections,
    "active": False,
    "settings": {"executionOrder": "v1", "saveDataSuccessExecution": "none"},
    "pinData": {},
    "meta": {"templateCredsSetupCompleted": True},
    "tags": [],
}

OUT.write_text(json.dumps(workflow, indent=2) + "\n", encoding="utf-8")
print(f"wrote {OUT.name}: {len(nodes)} nodes, {sum(len(c['main'][0]) for c in connections.values())} connections")
