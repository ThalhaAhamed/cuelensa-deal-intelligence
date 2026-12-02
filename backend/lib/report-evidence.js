import { correctTechnicalSpelling } from "./technical-sources.js";

const promise = /^(?:(?:yes|agreed|okay|uh|um)[, ]+)*(?:i|we)(?:['’]ll| will)\s+((?:send|share|provide|deliver|schedule|book|confirm|review|test|verify|prepare|upload|submit|update|email|follow up|check|investigate|draft|complete)\s+.+)$/i;
const conditional = /\b(?:if|unless|provided that|assuming|depending on|try to|might|maybe|probably)\b/i;
const deadline = /\s+(?:by|before|on)\s+((?:next |this )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|week)|today|tomorrow|(?:the )?end of (?:day|week)|\d{4}-\d{2}-\d{2})$/i;
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

export function reportCorrections(client) {
  const hasMeetStreamContext = [client.offering, ...(client.documents || []).filter(doc => doc.approved_technical).map(doc => doc.name)]
    .some(value => /\bMeetStream\b/i.test(value || ""));
  return text => {
    let corrected = correctTechnicalSpelling(text).replace(/\b(?:2\s+2nd|two\s+second|2[- ]sec(?:ond)?)\s+latency\b/gi, "two-second latency");
    if (hasMeetStreamContext && /\b(?:transcri\w*|webhooks?)\b/i.test(corrected)) {
      corrected = corrected.replace(/\b(?:midstream|(?:meet|meat)\s+stream|meetstream)\b/gi, "MeetStream");
    }
    return corrected;
  };
}

export function agreedFollowUps(transcript, correct = text => text) {
  const steps = new Map();
  for (const line of transcript) {
    const owner = line.role === "rep" ? "us" : line.role === "client" ? "client" : null;
    if (!owner) continue;
    for (const { segment } of sentences.segment(line.text)) {
      const evidence = segment.trim();
      if (evidence.endsWith("?") || conditional.test(evidence)) continue;
      const pledged = promise.exec(evidence.replace(/[.!]$/, ""))?.[1];
      if (!pledged || pledged.length > 300) continue;
      const due = deadline.exec(pledged);
      const action = correct(due ? pledged.slice(0, due.index) : pledged);
      const key = JSON.stringify([owner, action.toLowerCase(), due?.[1].toLowerCase() || ""]);
      if (!steps.has(key)) steps.set(key, { action, owner, due: due?.[1] || "", evidence, speaker: line.speaker });
    }
  }
  return [...steps.values()];
}
