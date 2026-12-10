"""Mail a mailbox sent to itself on someone else's behalf (1.160.2).

A system that sends as the owner's mailbox (a booking portal, a phone agent's call report) and writes to the owner produces a
message Gmail files as Sent only: SENT, no INBOX, already read. It looks exactly like an email the owner started, so the watcher
left it out (a scope's "new outbound" rule) or, when it did read it, showed it to the judge as the owner's own message. Damon,
2026-12-09: 34 of 35 portal notices since Dec 2 went that way, among them a customer's booking nobody saw.

Such a message is sent under another address (an alias of the mailbox, e.g. agents@ for damon@) and has the owner's own address
in To or Cc. A message the owner wrote has their address in From; one they wrote to someone else has it in neither To nor Cc.
"""
from __future__ import annotations

import re

ADDRESS_RX = re.compile(r"[^\s<>,;:\"()\[\]]+@[^\s<>,;:\"()\[\]]+\.[^\s<>,;:\"()\[\]]+")


def addresses(value: str | None) -> set[str]:
    """The lower-cased email addresses in a header value."""
    return {a.lower() for a in ADDRESS_RX.findall(value or "")}


def self_addressed(labels, frm: str | None, to: str | None, cc: str | None, mailbox: str | None) -> bool:
    """A sent message the owner did not write: sent from another address of their mailbox, to them."""
    mailbox = (mailbox or "").strip().lower()
    if not mailbox or "SENT" not in set(labels or []):
        return False
    return mailbox in addresses(f"{to or ''}, {cc or ''}") and mailbox not in addresses(frm)
