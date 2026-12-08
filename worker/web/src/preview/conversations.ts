// Full-length conversations for the preview, so a transcript can be judged at its real length. They
// follow Hazel's script (assistant/receptionist-instructions.md): the greeting that says she is an AI
// assistant and the line is recorded, the questions in order, a spelling check only when a name is
// unclear, the read-back ("Let me make sure I have this right."), and the goodbye. Everyone and
// everything here is made up: the people, the companies, the numbers (555), the addresses (.example).
//
// Each turn is [speaker, words, seconds after the call was answered]. "{day}" and "{next}" are the
// weekday of the meeting Hazel held (and the day after), filled in when the preview starts, because the
// preview moves every time forward to the day it is opened.

export type Turn = readonly ["assistant" | "caller", string, number];

const GREETING = "Hi, you've reached N8 Builds. This is Hazel, Nathan's AI assistant, and this call is recorded. Who's calling, please?";

/** A recruiter, about three and a half minutes, with a held meeting. */
export const RECRUITER: readonly Turn[] = [
  ["assistant", GREETING, 0],
  ["caller", "Hi Hazel, this is Priya Sample. I'm a recruiter with Contoso Talent.", 7],
  ["assistant", "Thanks, Priya. Could you spell your last name for me?", 13],
  ["caller", "Sure, it's S, A, M, P, L, E. Sample.", 17],
  ["assistant", "Got it, Priya Sample with Contoso Talent. What are you calling about?", 23],
  ["caller", "I have a senior full-stack contract I think Nathan would be a great fit for, and I wanted to see if he's open to new work.", 29],
  ["assistant", "Thanks. What's the role, and which company is hiring?", 39],
  ["caller", "It's a senior full-stack engineer, React and Node, mostly building their patient scheduling tools. The client is Northwind Health.", 44],
  ["assistant", "Is it remote, hybrid or on site, and is it full-time, part-time or contract?", 56],
  ["caller", "Hybrid, two days a week in their Irvine office. It's a six-month contract, with a real chance to convert to full-time after that.", 62],
  ["caller", "And the rate is somewhere around eighty-five to ninety-five an hour, depending on experience.", 74],
  ["assistant", "Nathan handles that himself. I can pass your question along.", 81],
  ["caller", "That's fine, I just wanted him to have the number.", 86],
  ["assistant", "Understood. Could you email the job description to contact at n8builds dot dev?", 90],
  ["caller", "Yes, I'll send it right after this call.", 97],
  ["assistant", "Thank you. Is the number you're calling from the best way for Nathan to reach you?", 101],
  ["caller", "Yes, this one is my direct line. My email is priya at contoso talent dot example, if that's easier.", 107],
  ["assistant", "That's priya at contoso talent dot example. Did I get that right?", 116],
  ["caller", "Perfect, yes.", 122],
  ["assistant", "When are good times for Nathan to call you back?", 125],
  ["caller", "Weekdays after two in the afternoon work best for me. I'd love to set up a twenty-minute screen this week if he's interested.", 129],
  ["assistant", "I can look for a time for a call. One moment.", 140],
  ["assistant", "I have {day} at 2 PM or {next} at 3 PM, Pacific time. Would either of those work?", 147],
  ["caller", "{day} at two is great.", 155],
  ["assistant", "I've put a hold on {day} at 2 PM. Nathan will confirm the time by email.", 159],
  ["caller", "Wonderful, thank you.", 166],
  ["assistant", "Let me make sure I have this right.", 169],
  [
    "assistant",
    "Priya Sample from Contoso Talent is calling about a six-month senior full-stack contract with Northwind Health, hybrid in Irvine. You'll email the job description, and a call is held for {day} at 2 PM. Is that right?",
    172,
  ],
  ["caller", "That's exactly right.", 190],
  ["assistant", "Thanks, Priya. I'll make sure Nathan gets your message. Goodbye.", 194],
  ["caller", "Thanks, bye.", 199],
];

/** A client who wants a website rebuilt, about four and a half minutes. */
export const CLIENT: readonly Turn[] = [
  ["assistant", GREETING, 0],
  ["caller", "Hi, it's Marco Example from Fabrikam Dental. Nathan built a small site for a friend of mine and I'd like to talk to him about ours.", 8],
  ["assistant", "Thanks, Marco. What would you like Nathan's help with?", 21],
  ["caller", "Our website is pretty old. We want it rebuilt, and the big thing is online booking, so patients can pick an appointment without calling the front desk.", 26],
  ["caller", "Right now the front desk spends half the morning on the phone just moving appointments around.", 41],
  ["assistant", "That makes sense. Roughly when would you like it done?", 50],
  ["caller", "We're opening a second office in February, so ideally before then. Late January at the latest.", 55],
  ["assistant", "Understood, before a February opening. Is there anything else Nathan should know?", 67],
  ["caller", "We use a practice management system for scheduling, so the booking would need to talk to it. I can send him the name of it.", 73],
  ["caller", "And we'd want the new site to work in Spanish too. About a third of our patients prefer it.", 88],
  ["assistant", "Thank you. I'll include both. What's the best way for Nathan to reach you?", 98],
  ["caller", "This number is my cell, that's best.", 104],
  ["assistant", "That's 949 555 0121. Is that right?", 109],
  ["caller", "Yes.", 115],
  ["assistant", "When are good times for Nathan to call you back?", 117],
  ["caller", "Tuesday or Wednesday mornings, before the first patients come in. Eight to ten.", 121],
  ["caller", "Actually, could we just set up a short call now?", 132],
  ["assistant", "I can look for a time. One moment.", 136],
  ["assistant", "I have {day} at 10 AM, Pacific time. Would that work?", 142],
  ["caller", "Ten is when we open, but I can make it work for half an hour.", 148],
  ["assistant", "I've put a hold on {day} at 10 AM. Nathan will confirm the time by email.", 156],
  ["assistant", "Let me make sure I have this right.", 164],
  [
    "assistant",
    "Marco Example from Fabrikam Dental wants the clinic website rebuilt with online booking that works with your scheduling system, in English and Spanish, before a February opening. A call is held for {day} at 10 AM. Is that right?",
    167,
  ],
  ["caller", "Yes, that's it. Thanks, Hazel.", 186],
  ["assistant", "Thanks, Marco. I'll make sure Nathan gets your message. Goodbye.", 190],
];

/** A cold sales call, flagged, about forty seconds. */
export const SALES: readonly Turn[] = [
  ["assistant", GREETING, 0],
  ["caller", "Hey there, we're updating the business listing for N8 Builds. Can you confirm the owner's email for me?", 8],
  ["assistant", "Who's calling, please, and what company are you with?", 15],
  ["caller", "This is the listings team. We help local businesses show up first on search and maps, and right now your listing is incomplete.", 19],
  ["assistant", "Nathan isn't interested, thank you. Goodbye.", 30],
];

/** Nobody spoke. */
export const SILENT: readonly Turn[] = [
  ["assistant", GREETING, 0],
  ["assistant", "Hello, is anyone there?", 11],
  ["assistant", "I'm sorry, I'm having trouble hearing you. Please try calling back later. Goodbye.", 19],
];

/** What voicemail callers said, transcribed. About 30 to 50 seconds each at a natural pace. */
export const VOICEMAIL_WORDS: Record<string, string> = {
  "demo-0002-voicemail":
    "Hi, this is Dana. I'm calling about the quote you sent last week for the booking site. We went through it at our team meeting, and we'd like to go ahead, but we have a couple of questions about the second phase and the monthly hosting cost. Could you give me a call back this afternoon? I'm at my desk until about five. My number is 310 555 0117. Thanks so much, talk soon.",
  "demo-0007-voicemail-spam":
    "This is an important message about your business listing. Your profile may be removed from search results. Press one now to speak with a listing specialist, or call us back to keep your listing active.",
  "demo-0018-voicemail-contact":
    "Hey Nathan, it's Marco from Fabrikam Dental. Just following up on the booking site. I sent over the name of our scheduling system this morning, and our office manager put together a list of the appointment types we need. Also, the new office lease got signed, so February is firm now. No rush, but if you could call me back before Friday that would be great. Thanks, bye.",
};
