import assert from "node:assert/strict";
import { test } from "node:test";
import { generateReport } from "../backend/lib/ai.js";
import { findTechnicalSource } from "../backend/lib/technical-sources.js";

test("reports distinguish explicit promises from ideas and preserve unedited transcript evidence", async () => {
  const lines = [
    { speaker: "Client", role: "client", text: "How does meat stream send updates to our web hook?" },
    { speaker: "Client", role: "client", text: "We need a 2 2nd latency target." },
    { speaker: "Client", role: "client", text: "Could you send the sample payload?" },
    { speaker: "Rep", role: "rep", text: "I'll schedule a meeting if the team is ready." },
    { speaker: "Rep", role: "rep", text: "Uh, yes, I will send the v2.1 webhook payload by Friday." },
    { speaker: "Assistant", role: "agent", text: "I will email the recap." },
  ];
  const c = { name: "Example Client", documents: [{ name: "MeetStream documentation", approved_technical: true }] };
  const { report, reportTranscript } = await generateReport({
    c, transcript: lines, localOnly: true, signals: [{ type: "requirement", summary: "Stated requirement", quote: lines[1].text, speaker: "Client" }],
  });
  assert.deepEqual(reportTranscript.map(line => line.text), lines.map(line => line.text));
  assert.equal(reportTranscript[0].corrected_text, "How does MeetStream send updates to our webhook?");
  assert.equal(reportTranscript[1].corrected_text, "We need a two-second latency target.");
  assert.equal(report.client_requirements[0].requirement, reportTranscript[1].corrected_text);
  assert.deepEqual(report.next_steps, [{
    action: "send the v2.1 webhook payload", owner: "us", due: "Friday", speaker: "Rep", evidence: lines[4].text,
  }]);
  const unconfirmed = await generateReport({ c: { name: "Example" }, transcript: lines.slice(0, 3), localOnly: true, signals: [] });
  assert.deepEqual(unconfirmed.report.next_steps, []);
  assert.equal(unconfirmed.reportTranscript[0].corrected_text, "How does meat stream send updates to our webhook?");
  assert.equal(unconfirmed.report.transcript_quality, "fair");
  assert.equal(unconfirmed.report.client_requirements[0].requirement, "We need a two-second latency target.");
  assert.equal(unconfirmed.reportSignals[0].quote, lines[1].text);
});

test("live source matching recognizes split technical terms and keeps quoted evidence unchanged", () => {
  const quote = "Live transcript updates are delivered to a webhook.";
  const doc = { id: "fixture", name: "Example documentation", text: quote, approved_technical: true };
  const spoken = { role: "client", text: "How do we receive live transcript updates via web hooks." };
  assert.deepEqual(findTechnicalSource({ documents: [doc] }, [spoken]), {
    question: spoken.text, sources: [{ id: doc.id, name: doc.name, quote }],
  });
  assert.equal(findTechnicalSource({ documents: [{ ...doc, approved_technical: false }] }, [spoken]), null);
  // A rep asking about the client's setup is not answered from product sources.
  assert.equal(findTechnicalSource({ documents: [doc] }, [{ role: "rep", text: "Do you use web hooks for live transcript updates?" }]), null);
});

test("a payload follow-up uses the recent webhook topic and requires payload evidence", () => {
  const anchor = { role: "client", text: "How do live transcript updates reach our webhook?" };
  const followUp = { role: "client", text: "And which payload fields come through?" };
  const generic = { id: "generic", name: "Example overview", text: "Live transcript updates are delivered to a webhook.", approved_technical: true };
  const payload = { id: "payload", name: "Example payloads", text: "Each transcript webhook payload uses JSON and includes the event type.", approved_technical: true };
  assert.equal(findTechnicalSource({ documents: [generic, payload] }, [followUp]), null);
  assert.equal(findTechnicalSource({ documents: [generic] }, [followUp], [anchor]), null);
  assert.deepEqual(findTechnicalSource({ documents: [generic, payload] }, [followUp], [anchor]), {
    question: followUp.text, sources: [{ id: payload.id, name: payload.name, quote: payload.text }],
  });
});
