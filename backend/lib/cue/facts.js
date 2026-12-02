// Reads one transcript line and reports what happened in it. Pure pattern matching: no network, no state.
import { normalize } from "./text.js";

export const SLOTS = {
  pain: "main problem",
  current_solution: "current solution",
  requirements: "technical requirements",
  timeline: "timeline",
  decision_makers: "decision-makers",
  budget: "budget",
  success_criteria: "success criteria",
};

const MONEY = /(?:[$€£₹]\s?\d[\d,.]*(?:\s?(?:k|m|bn|thousand|million|lakhs?|crores?))?|\b\d[\d,.]*\s?(?:k|thousand|million|lakhs?|crores?)?\s?(?:dollars|usd|eur|euros|pounds|rupees|inr)\b|\b\d[\d,.]*\s?(?:k|lakhs?|crores?)\b)/i;
const MONTH = "(?:january|february|march|april|may|june|july|august|september|october|november|december)";
const WHEN = `(?:${MONTH}|q[1-4]|quarter|week|month|year|spring|summer|autumn|winter|monday|tuesday|wednesday|thursday|friday|\\d+\\s?(?:days?|weeks?|months?))`;

// What the client says that fills a discovery gap.
const CAPTURE = {
  budget: [MONEY, /\bbudget\b.{0,40}\b(?:approved|allocated|set aside|set|tight|limited|frozen|around|about|under|up to|not (?:yet )?(?:approved|set|decided))\b/i,
    /\b(?:no|don'?t have (?:a |any )?|haven'?t (?:set|got) (?:a )?)budget\b/i, /\b(?:tight|limited) budget\b/i],
  timeline: [new RegExp(`\\b(?:by|before|within|in|end of|start of|this|next)\\b[^.?!]{0,18}\\b${WHEN}\\b`, "i"),
    /\b(?:go[- ]?live|deadline|launch|roll ?out|renewal|renews|expires?)\b[^.?!]{0,40}\b(?:is|in|by|on|next|this)\b/i],
  decision_makers: [/\b(?:my|our) (?:boss|manager|cfo|cto|ceo|coo|director|vp|head of \w+|board|procurement|legal|finance|it team|leadership|founder)\b/i,
    /\b(?:decision[- ]?(?:maker|committee)|sign[- ]?off|signs? off|procurement|i(?:'ll| will)? (?:make|own|have) the (?:decision|call)|(?:it'?s )?up to me|i decide)\b/i],
  current_solution: [/\b(?:we (?:currently |today |still )?(?:use|are using|run|rely on|have been using)|we'?re (?:using|on)|currently (?:using|use)|right now we|today we|our current|spreadsheets?|manual(?:ly)?|in[- ]house)\b/i],
  success_criteria: [/\b(?:success (?:would|looks?|means|is)|we'?d consider (?:it|this) a (?:success|win)|the goal is|we want to (?:reduce|increase|cut|improve|halve|double)|kpi|our target|we(?:'ll| will) measure)\b/i],
};

// What the presenter asks that shows a gap is being covered.
const ASK = {
  pain: /\b(?:challenge|problem|pain|struggl|frustrat|biggest|slowing|difficult)\w*/i,
  current_solution: /\b(?:today|currently|current|right now|existing|at the moment)\b|\bwhat (?:are you|do you) (?:use|using)\b|\bhow (?:are|do) you (?:\w+ )?(?:handl|manag|do)\w*/i,
  requirements: /\b(?:requirements?|must[- ]haves?|need (?:it )?to|technical|integrat\w+|systems? (?:do|would) (?:it|this)|what would (?:it|this) need)\b/i,
  timeline: /\b(?:timeline|deadline|go[- ]?live|by when|when (?:do|would|are|does) |how soon|target date)\b/i,
  decision_makers: /\b(?:who else|who (?:is|will be|would be|needs to be|signs|decides|makes)|decision|approv\w+|sign[- ]?off|stakeholders?|involved)\b/i,
  budget: /\b(?:budget|spend|investment|price range|set aside|allocated)\b/i,
  success_criteria: /\b(?:success|measure|good look like|goals?|outcomes?|win look)\b/i,
};

const CONCERNS = {
  price: /\b(?:expensive|pricey|costly|too (?:much|high)(?: for us)?|over (?:our )?budget|(?:tight|limited) budget|budget(?:s)? (?:is|are|has been) (?:very |really |pretty )?(?:tight|limited|frozen|cut)|can'?t afford|cheaper|price is (?:high|steep)|cost(?:s)? (?:too much|a lot))\b/i,
  timing: /\b(?:not (?:a )?priority|not right now|bad timing|too busy|(?:no|don'?t have (?:the )?)bandwidth|on hold|revisit (?:this|it) (?:later|next)|(?:maybe|probably) next (?:quarter|year)|pause (?:this|it))\b/i,
  security: /\b(?:security|compliance|gdpr|soc ?2|hipaa|iso ?27001|data (?:privacy|residency|protection)|infosec|penetration test)\b/i,
  integration: /\b(?:integrat\w+|compatib\w+|migrat\w+|work with (?:our|the|their)|connect(?:ed|s)? (?:to|with|into) (?:our|the|their))\b/i,
  dissatisfaction: /\b(?:frustrat\w+|disappointed|unhappy|not (?:very |really )?happy|annoy\w+|keeps? (?:breaking|failing|crashing)|doesn'?t work|isn'?t working|not working|let (?:us )?down|poor support|terrible|fed up)\b/i,
  switching: /\b(?:switching (?:cost|effort|is)|retrain\w*|locked in|contract (?:runs|until)|under contract|change management|already (?:invested|paid for))\b/i,
  authority: /\b(?:need to (?:check|talk|run (?:it|this) (?:by|past)|ask (?:my|our))|have to convince|not (?:just )?my (?:call|decision))\b/i,
  hesitation: /\b(?:worried|worry|concern(?:ed|s)?|not sure|skeptical|sceptical|hesitant|risky|nervous|not convinced|not comfortable|doubts?|not ready)\b/i,
};
const WORRY = /\b(?:worr\w+|concern\w*|hard|difficult|painful|nightmare|problem|headache|not sure|risk\w*|issue|break|before (?:we|anything)|blocker|require\w*|need)\b|\?/i;
const NO_WORRY = /\b(?:no|not|never|don'?t have any|without any|zero)\s+(?:really |a |any )?(?:big |major |real )?(?:concern\w*|worr(?:y|ies|ied)|problems?|issues?)\b/i;

// Words that show the presenter is responding to a category of concern.
export const CONCERN_TOPIC = {
  price: /\b(?:price|pricing|cost|budget|value|roi|return|payment|discount|compare|expensive)\w*/i,
  timing: /\b(?:timing|time|later|quarter|wait|priority|phase|schedule|bandwidth)\w*/i,
  security: /\b(?:security|compliance|privacy|soc|gdpr|data|audit|encrypt)\w*/i,
  integration: /\b(?:integrat|api|connect|sync|migrat|compatib|system)\w*/i,
  dissatisfaction: /\b(?:sorry|understand|frustrat|fix|support|resolve|hear you)\w*/i,
  switching: /\b(?:switch|migrat|onboard|training|contract|transition)\w*/i,
  authority: /\b(?:who|decision|approv|stakeholder|one[- ]pager|join|boss|cfo|cto)\w*/i,
  hesitation: /\b(?:concern|worr|confiden|pilot|risk|understand|what would)\w*/i,
};

const BUYING = {
  pricing: /\b(?:how much (?:is|does|would|will|do)|what (?:does|would|will) (?:it|this|that) cost|(?:send|share|see|get) (?:us |me )?(?:the |your |a )?(?:pricing|quote|price)|what(?:'s| is| are)? (?:your|the) pric\w+|pricing (?:work|look|options)|per (?:seat|user) (?:price|cost))\b/i,
  rollout: /\b(?:how (?:soon|long|quickly) (?:can|could|would|does|will|is)|when (?:can|could) (?:we|you) (?:start|go live|get)|implementation|onboarding|roll(?:ing)? ?out|deployment|time to (?:go live|deploy|implement))\b/i,
  pilot: /\b(?:trial|pilot|proof of concept|poc|try (?:it|this) (?:out|with)|test (?:it|this) with)\b/i,
  demo: /\b(?:demo|show (?:me|us)|can we see|could we see|walk (?:me|us) through)\b/i,
  proposal: /\b(?:proposal|contract|agreement|msa|purchase order|next steps?|get started|move forward|go ahead|sign (?:up|this|it))\b/i,
  urgency: /\b(?:asap|urgent\w*|as soon as possible|can'?t wait|before (?:the |our )?(?:audit|renewal|launch|season|peak|deadline|end of)|we need (?:this|it) (?:by|before)|hard deadline)\b/i,
  budget_available: /\bbudget\b.{0,30}\b(?:approved|allocated|set aside|signed off|available)\b|\b(?:approved|allocated|set aside)\b.{0,30}\bbudget\b/i,
  positive: /\b(?:love (?:that|this|it)|that'?s (?:great|exactly|perfect|huge)|exactly what we need|really (?:like|helpful|useful)|impressive|this would (?:help|solve|save)|game changer)\b/i,
};
const UNAPPROVED = /\b(?:not|never|no|n't|isn't|hasn't|haven't)\b[^.?!]{0,25}\b(?:approved|allocated|set aside|signed off|available)\b|\b(?:approved|allocated|signed off|available)\b[^.?!]{0,12}\byet\b|\b(?:pending|awaiting|waiting (?:for|on))\b[^.?!]{0,25}\b(?:approval|budget)\b/i;
const NOT_BUYING =/\b(?:not|no need|don'?t (?:need|want)|too early|before (?:any|we (?:even )?(?:talk|discuss)))\b[^.?!]{0,30}\b(?:demo|pilot|trial|proposal|contract|pricing)\b/i;

const PAIN = /\b(?:struggl\w*|frustrat\w*|painful|pain point|headache|challenge|bottleneck|manual(?:ly)?|spreadsheets?|takes (?:forever|too long|hours|days)|hours (?:a|per|every) (?:day|week|month)|error[- ]prone|miss(?:ed|ing) (?:\w+ )?(?:deals|leads|deadlines|orders|calls|windows|targets|slots|appointments|deliveries)|by hand|churn|losing (?:customers|deals|clients|money|time)|no visibility|can'?t (?:see|track|measure)|double entry|re-?typ\w+|chasing|slow(?:ing)? us)\b/i;
const EXPANSION = /\b(?:expand\w*|we'?re growing|growth plans?|hiring|new (?:region|market|office|site|team|product|line|warehouse|location|branch|campus)|opening (?:a|another|two|three)|acquir\w+|merg(?:er|ing)|roll(?:ing)? (?:it )?out to|other (?:teams?|departments?)|another (?:team|department|location)|next year we)\b/i;
const WISH = /\b(?:i wish|we wish|would be (?:nice|great|amazing|helpful) if|if only|ideally|we'?ve been wanting|we'?d love to)\b/i;
const REQUIREMENT = /\b(?:we need|we(?:'d| would|'ll| will)(?: also)? need|we require|must[- ]have|must be|must (?:support|work|integrate)|has to|needs? to (?:be able|support|work|integrate|handle|sync)|requirement|non[- ]negotiable|important (?:for|to) us|deal[- ]?breaker|\d+\s?(?:users|seats|reps|agents|locations|people|sites|drivers|teachers|students))\b/i;

const COMPETITOR_LEAD = /\b(?:[Aa]lso (?:looking at|evaluating|talking (?:to|with)|considering|speaking (?:to|with))|[Ww]e(?:'re| are)? (?:also )?(?:currently )?(?:use|using|evaluating|considering|looking at|trialling|trialing)|[Cc]urrently (?:use|using|with)|[Ss]witch(?:ing)? from|[Cc]ompar(?:e|ing) (?:you )?(?:with|to|against))\s+((?:[A-Z][\w.-]*)(?:\s[A-Z][\w.-]*)?)/;
const NOT_NAMES = new Set("a an the our some it this that these those another other two three several spreadsheets spreadsheet paper email both many few all them their your my his her options vendors tools".split(" "));
const UNNAMED_COMPETITOR = /\b(?:competitors?|other vendors?|another (?:vendor|provider|option|supplier)|short ?list|other options|rfp|other (?:tools|providers|suppliers) (?:too|as well))\b/i;

const QUESTION = /\?|(?:^|[.!?]\s+)(?:(?:also|so|and|but|okay|ok|just to clarify)[, ]+)*(?:can|could|would|do|does|did|is|are|will|how|what|where|which|when|who|why|have you|has)\b|\b(?:can you|do you|does your|how does|whether)\b/i;
const ASKED = /\?\s*$|^\s*(?:(?:also|so|and|but|okay|ok|just to clarify)[, ]+)*(?:can|could|would|do|does|did|is|are|will|has|have you)\b/i;
const ACCEPT =/\b(?:that (?:works|helps|makes sense|answers (?:it|my question|that)|sounds (?:good|fine|reasonable|great))|makes sense|that'?s (?:fine|fair|good|reassuring|helpful|great)|fair enough|sounds (?:good|great|reasonable)|i'?m (?:happy|comfortable|reassured) with|good to (?:hear|know)|no (?:more )?concerns?|that covers it)\b/i;
const WRAP_UP = /\b(?:(?:almost |nearly |running )?out of time|(?:have|got|need) to (?:drop|run|jump)|wrap(?:ping)? (?:up|this up|it up)|before we (?:go|wrap|finish|close)|last (?:question|thing) (?:from|before)|(?:five|two|a few) minutes left|thanks (?:everyone|all) for)\b/i;
const PROMISE = /\b(?:i(?:'ll| will)|we(?:'ll| will)|let me)\s+(?:send|share|follow up|get back|confirm|check|schedule|set up|prepare|email|put together|loop)\b[^.?!]*/i;
const PITCH = /\b(?:our (?:platform|product|solution|tool|system|team|app)|we (?:offer|provide|have|also|can|do|support|built)|the (?:platform|product|solution|dashboard|feature)|you can|it (?:lets|allows|gives|does))\b/i;
const NEXT_STEP = /\b(?:next step|schedule|book (?:a|some)|calendar|demo|pilot|proposal|follow[- ]?up (?:call|meeting|session))\b/i;

const first = (text, patterns) => {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match[0];
  }
  return null;
};

/** Names we should treat as a competitor even without a lead-in phrase. */
const mentions = (text, name) => new RegExp(`(?:^|\\W)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|\\W)`, "i").test(text);

export function readLine(line, { competitors = [] } = {}) {
  const text = String(line.text || "").replace(/[’‘]/g, "'");
  const isQuestion = QUESTION.test(text);
  const facts = { isQuestion, wrapUp: WRAP_UP.test(text), accepts: false, captured: {}, asked: [], concerns: [], buying: [],
    competitors: [], requirement: null, pain: null, expansion: null, wish: null, promise: null, pitch: false, nextStep: false };

  if (line.role === "rep") {
    // Only questions count as covering a gap: "our budget tool" is not asking about budget.
    if (isQuestion) {
      for (const sentence of text.split(/(?<=[.!?])\s+/)) {
        if (!QUESTION.test(sentence)) continue;
        for (const [slot, pattern] of Object.entries(ASK)) if (pattern.test(sentence) && !facts.asked.includes(slot)) facts.asked.push(slot);
      }
    }
    facts.promise = text.match(PROMISE)?.[0] || null;
    facts.pitch = PITCH.test(text);
    facts.nextStep = NEXT_STEP.test(text);
    return facts;
  }
  if (line.role !== "client") return facts;

  // A question ("What's your budget policy?") asks about a slot; it does not answer it. Judge each sentence on its own.
  // A question ends in "?" or opens with an inverted verb. "When we go live is March." is an answer.
  const statements = text.split(/(?<=[.!?])\s+/).filter((sentence) => !ASKED.test(sentence)).join(" ");
  for (const [slot, patterns] of Object.entries(CAPTURE)) {
    const found = first(statements, patterns);
    if (found) facts.captured[slot] = found;
  }
  facts.accepts = ACCEPT.test(text) || NO_WORRY.test(text);
  // "No concerns about security, but the price is too high" reassures about one thing only.
  const concernText = NO_WORRY.test(text) ? text.split(/\s*(?:[,;]|\b(?:but|however|though|although)\b)\s*/i).filter((part) => !NO_WORRY.test(part)).join(", ") : text;
  for (const [category, pattern] of Object.entries(CONCERNS)) {
    const match = concernText.match(pattern);
    if (!match) continue;
    // Mentioning security or an integration is only a concern when it comes with doubt, a need or a question.
    if ((category === "integration" || category === "security") && !WORRY.test(concernText)) continue;
    // "Concerned about security" is a security concern, not also a generic one.
    if (category === "hesitation" && facts.concerns.length) continue;
    facts.concerns.push({ category, phrase: match[0] });
  }
  if (!NOT_BUYING.test(text)) {
    for (const [kind, pattern] of Object.entries(BUYING)) {
      const match = text.match(pattern);
      if (!match) continue;
      if (kind === "budget_available" && UNAPPROVED.test(text)) continue;
      if (kind === "rollout" && !isQuestion && !/\b(?:how|when)\b/i.test(text)) continue;
      facts.buying.push({ kind, phrase: match[0] });
    }
  }
  const lead = text.match(COMPETITOR_LEAD)?.[1]?.replace(/[.,]$/, "");
  // "Connect it to our accounting system, we use X" names a system to work with, not a rival.
  const theirSystem = /\b(?:connect\w*|integrat\w*|sync\w*|alongside|plug(?:s|ged)? into|feed(?:s)? into|export\w*|accounting|erp|crm|payroll)\b/i.test(text);
  if (lead && !theirSystem && !NOT_NAMES.has(normalize(lead).split(" ")[0])) {
    facts.competitors.push({ name: lead, mode: /\b(?:use|using|currently|switch)\b/i.test(text) ? "using" : "evaluating" });
  }
  for (const name of competitors) {
    if (mentions(text, name) && !facts.competitors.some((item) => normalize(item.name) === normalize(name))) {
      facts.competitors.push({ name, mode: "mentioned" });
    }
  }
  if (!facts.competitors.length && UNNAMED_COMPETITOR.test(text)) facts.competitors.push({ name: null, mode: "evaluating" });
  facts.requirement = text.match(REQUIREMENT)?.[0] || null;
  facts.pain = text.match(PAIN)?.[0] || null;
  facts.expansion = text.match(EXPANSION)?.[0] || null;
  facts.wish = text.match(WISH)?.[0] || null;
  return facts;
}
