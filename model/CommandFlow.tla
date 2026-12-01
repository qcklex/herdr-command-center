---- MODULE CommandFlow ----
EXTENDS Naturals

CONSTANTS Immediate, Count, Overlap

Cmds == 1..Count

VARIABLES voice, text, via, cur, armed, row, agent, seenAs, typed, worked, writeTick, writeAtBlocked, writeConfirmed

voiceVars == <<voice, text, via, cur>>
dispVars == <<row, seenAs, typed, worked>>
panelVars == <<armed, writeTick, writeAtBlocked, writeConfirmed>>
vars == <<voice, text, via, cur, armed, row, agent, seenAs, typed, worked, writeTick, writeAtBlocked, writeConfirmed>>

Voices == {"idle", "listening", "processing", "heard", "needs_click", "editing", "sent", "cancelled", "error"}
Texts == {"none", "plain", "flagged"}
Rows == {"none", "queued", "seen", "sent", "done", "not_done"}
Statuses == {"idle", "working", "blocked"}

TypeOK ==
  /\ voice \in Voices /\ text \in Texts /\ via \in {"none", "click", "timer"}
  /\ cur \in Cmds \cup {0}
  /\ armed \in BOOLEAN /\ row \in [Cmds -> Rows] /\ agent \in Statuses /\ seenAs \in [Cmds -> Statuses \cup {"none"}]
  /\ typed \in [Cmds -> BOOLEAN] /\ worked \in [Cmds -> BOOLEAN]
  /\ writeTick \in {0, 1} /\ writeAtBlocked \in BOOLEAN /\ writeConfirmed \in BOOLEAN

Init ==
  /\ voice = "idle" /\ text = "none" /\ via = "none" /\ cur = 0
  /\ armed = FALSE /\ row = [c \in Cmds |-> "none"] /\ agent = "idle" /\ seenAs = [c \in Cmds |-> "none"]
  /\ typed = [c \in Cmds |-> FALSE] /\ worked = [c \in Cmds |-> FALSE]
  /\ writeTick = 0 /\ writeAtBlocked = FALSE /\ writeConfirmed = FALSE

Startable == {"idle", "heard", "needs_click", "editing", "cancelled", "error"}

Free(c) == row[c] = "none" /\ \A d \in Cmds : d < c => row[d] # "none"

Fire(v) == \E c \in Cmds : /\ Free(c) /\ voice' = "sent" /\ via' = v /\ cur' = c /\ row' = [row EXCEPT ![c] = "queued"]

Arm(c, now) ==
  /\ text' = c
  /\ \/ c = "none" /\ voice' = "idle" /\ UNCHANGED <<via, cur, row>>
     \/ c = "flagged" /\ voice' = "needs_click" /\ UNCHANGED <<via, cur, row>>
     \/ c = "plain" /\ IF now THEN Fire("click") ELSE voice' = "heard" /\ UNCHANGED <<via, cur, row>>

ListenStart ==
  /\ voice \in Startable
  /\ voice' = "listening" /\ text' = "none"
  /\ UNCHANGED <<via, cur, dispVars, agent, panelVars>>

ListenStop ==
  /\ voice = "listening" /\ voice' = "processing"
  /\ UNCHANGED <<text, via, cur, dispVars, agent, panelVars>>

NoFinal ==
  /\ voice = "processing" /\ voice' = "error"
  /\ UNCHANGED <<text, via, cur, dispVars, agent, panelVars>>

Final(c) ==
  /\ voice \in {"listening", "processing"}
  /\ Arm(c, Immediate)
  /\ UNCHANGED <<seenAs, typed, worked, agent, panelVars>>

Submit(c, sendNow) ==
  /\ voice \in Startable /\ c \in {"plain", "flagged"}
  /\ Arm(c, Immediate \/ sendNow)
  /\ UNCHANGED <<seenAs, typed, worked, agent, panelVars>>

Timer ==
  /\ voice = "heard"
  /\ IF text = "flagged"
       THEN voice' = "needs_click" /\ UNCHANGED <<via, cur, row>>
       ELSE Fire("timer")
  /\ UNCHANGED <<text, seenAs, typed, worked, agent, panelVars>>

Approve ==
  /\ voice \in {"heard", "needs_click"}
  /\ Fire("click")
  /\ UNCHANGED <<text, seenAs, typed, worked, agent, panelVars>>

Cancel ==
  /\ voice \in {"listening", "processing", "heard", "needs_click", "editing", "error"}
  /\ voice' = "cancelled"
  /\ UNCHANGED <<text, via, cur, dispVars, agent, panelVars>>

BeginEdit ==
  /\ voice \in {"heard", "needs_click"} /\ voice' = "editing"
  /\ UNCHANGED <<text, via, cur, dispVars, agent, panelVars>>

CommitEdit(c) ==
  /\ voice = "editing"
  /\ Arm(c, Immediate)
  /\ UNCHANGED <<seenAs, typed, worked, agent, panelVars>>

Reset ==
  /\ voice = "sent" /\ (Overlap \/ row[cur] \in {"done", "not_done"})
  /\ voice' = "idle" /\ text' = "none" /\ via' = "none" /\ cur' = 0
  /\ IF Overlap
       THEN UNCHANGED dispVars
       ELSE /\ row' = [row EXCEPT ![cur] = "none"] /\ seenAs' = [seenAs EXCEPT ![cur] = "none"]
            /\ typed' = [typed EXCEPT ![cur] = FALSE] /\ worked' = [worked EXCEPT ![cur] = FALSE]
  /\ UNCHANGED <<agent, panelVars>>

Clear(c) ==
  /\ Overlap /\ row[c] \in {"done", "not_done"} /\ (voice # "sent" \/ cur # c)
  /\ row' = [row EXCEPT ![c] = "none"] /\ seenAs' = [seenAs EXCEPT ![c] = "none"]
  /\ typed' = [typed EXCEPT ![c] = FALSE] /\ worked' = [worked EXCEPT ![c] = FALSE]
  /\ UNCHANGED <<voiceVars, agent, panelVars>>

Deliver(c) ==
  /\ row[c] = "queued"
  /\ seenAs' = [seenAs EXCEPT ![c] = agent]
  /\ row' = [row EXCEPT ![c] = IF agent = "blocked" THEN "not_done" ELSE "seen"]
  /\ UNCHANGED <<voiceVars, typed, worked, agent, panelVars>>

Prompt(c) ==
  /\ row[c] = "seen"
  /\ IF agent = "blocked"
       THEN row' = [row EXCEPT ![c] = "not_done"] /\ UNCHANGED typed
       ELSE row' = [row EXCEPT ![c] = "sent"] /\ typed' = [typed EXCEPT ![c] = TRUE]
  /\ UNCHANGED <<voiceVars, seenAs, worked, agent, panelVars>>

Stop(c) ==
  /\ row[c] = "sent" /\ agent = "blocked" /\ row' = [row EXCEPT ![c] = "not_done"]
  /\ UNCHANGED <<voiceVars, seenAs, typed, worked, agent, panelVars>>

Resume(c) ==
  /\ row[c] = "not_done" /\ typed[c] /\ agent # "blocked" /\ row' = [row EXCEPT ![c] = "sent"]
  /\ UNCHANGED <<voiceVars, seenAs, typed, worked, agent, panelVars>>

Finish(c) ==
  /\ row[c] = "sent" /\ worked[c] /\ agent = "idle" /\ row' = [row EXCEPT ![c] = "done"]
  /\ UNCHANGED <<voiceVars, seenAs, typed, worked, agent, panelVars>>

NoteWork(s) == worked' = [c \in Cmds |-> IF row[c] = "sent" /\ s = "working" THEN TRUE ELSE worked[c]]

AgentStarts ==
  /\ agent \in {"idle", "blocked"} /\ agent' = "working" /\ NoteWork("working")
  /\ UNCHANGED <<voiceVars, row, seenAs, typed, panelVars>>

AgentBlocks ==
  /\ agent \in {"idle", "working"} /\ agent' = "blocked"
  /\ UNCHANGED <<voiceVars, row, seenAs, typed, worked, panelVars>>

AgentFinishes ==
  /\ agent = "working" /\ agent' = "idle"
  /\ UNCHANGED <<voiceVars, row, seenAs, typed, worked, panelVars>>

ToggleArmed ==
  /\ armed' = ~armed
  /\ UNCHANGED <<voiceVars, dispVars, agent, writeTick, writeAtBlocked, writeConfirmed>>

PanelWrite(confirmed) ==
  /\ armed /\ (agent # "blocked" \/ confirmed)
  /\ writeTick' = 1 - writeTick /\ writeAtBlocked' = (agent = "blocked") /\ writeConfirmed' = confirmed
  /\ UNCHANGED <<voiceVars, dispVars, agent, armed>>

Next ==
  \/ ListenStart \/ ListenStop \/ NoFinal
  \/ \E c \in Texts : Final(c)
  \/ \E c \in {"plain", "flagged"}, n \in BOOLEAN : Submit(c, n)
  \/ Timer \/ Approve \/ Cancel \/ BeginEdit
  \/ \E c \in Texts : CommitEdit(c)
  \/ Reset
  \/ \E c \in Cmds : Clear(c) \/ Deliver(c) \/ Prompt(c) \/ Stop(c) \/ Resume(c) \/ Finish(c)
  \/ AgentStarts \/ AgentBlocks \/ AgentFinishes
  \/ ToggleArmed
  \/ \E b \in BOOLEAN : PanelWrite(b)

Spec == Init /\ [][Next]_vars /\ (\A c \in Cmds : WF_vars(Deliver(c)) /\ WF_vars(Prompt(c))) /\ WF_vars(Timer)

FlaggedOnlyByClickState == (voice = "sent" /\ text = "flagged") => via = "click"
NothingSentWhilePending == (~Overlap /\ voice \in {"listening", "processing", "heard", "needs_click", "editing"}) => \A c \in Cmds : row[c] = "none"
TypedOnlyAfterSend == \A c \in Cmds : typed[c] => row[c] \in {"sent", "done", "not_done"}
NoTypeAfterBlockedRead == \A c \in Cmds : typed[c] => seenAs[c] # "blocked"
BlockedReadSendsNothing == \A c \in Cmds : (row[c] = "not_done" /\ seenAs[c] = "blocked") => ~typed[c]
CurrentIsSent == voice = "sent" => (cur \in Cmds /\ row[cur] # "none")

FlaggedLeavesByClick == [][(voice' = "sent" /\ voice # "sent" /\ text' = "flagged") => via' = "click"]_vars
TypesOnlyWhenUnblocked == [][\A c \in Cmds : (typed'[c] /\ ~typed[c]) => (agent # "blocked" /\ seenAs[c] # "blocked")]_vars
WritesOnlyWhenArmed == [][writeTick' # writeTick => (armed /\ (writeAtBlocked' => writeConfirmed'))]_vars
OneRowPerSend == [][\A c \in Cmds : (row'[c] = "queued" /\ row[c] # "queued") => (voice' = "sent" /\ cur' = c /\ \A d \in Cmds : d # c => row'[d] = row[d])]_vars

QueuedResolves == \A c \in Cmds : row[c] = "queued" ~> row[c] # "queued"
SeenResolves == \A c \in Cmds : row[c] = "seen" ~> row[c] # "seen"
HeardResolves == voice = "heard" ~> voice # "heard"
====
