import crypto from "node:crypto";

// The meeting assistant's tools get a credential of their own. The callback secret sits in URLs MeetStream calls back
// and may appear in logs, so it must not also be what unlocks client history and commitments.
export const toolSecret = (callbackSecret) => crypto.createHmac("sha256", callbackSecret).update("cuelensa:assistant-tools").digest("hex");
