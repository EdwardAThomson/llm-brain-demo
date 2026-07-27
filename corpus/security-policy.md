---
doc_id: security-policy
title: Information Security Policy
acl: public
---

This policy applies to everyone at Meridian and to every system that holds
customer data, including the databases behind Atlas Core, Atlas Insights, and
Atlas Connect. It is owned by Engineering and approved by Leadership.

## Access to customer data

Access follows least privilege, and least privilege is enforced by the systems
themselves rather than by instruction. Nobody at Meridian holds a standing
credential that can read all customer records; access is granted per role, and
the role is applied at the point the query runs.

In practice this means two things. Support staff working a ticket see the fields
they need to resolve it — the customer's contact details, their products, and
their open orders — and do not see revenue or lifecycle fields that have no
bearing on the ticket. Analysts in Finance see aggregate and lifecycle data
including closed accounts, and see contact details only in masked form, because
an analyst has no reason to email a customer.

Both views come from the same database and the same query path. The difference is
the role the query executes as, which is why a support engineer cannot widen
their own access by changing a request, a filter, or a URL.

Requests for a wider view go to the Support Manager and then to Engineering, are
granted for a stated period, and lapse automatically. There is no permanent
elevated role.

## Credentials and devices

Every Meridian account uses single sign-on with multi-factor authentication, and
shared logins are prohibited without exception — a shared account destroys the
audit trail that makes the rest of this policy checkable. Production database
credentials live in the secrets manager, are never pasted into tickets or chat,
and are never committed to a repository.

Laptops are company-issued, disk-encrypted, and enrolled in device management.
Customer data is not copied to a personal device, a personal cloud account, or a
spreadsheet emailed outside the company. Where a customer asks for an export,
Support generates it through the product rather than from a database client.

Leavers lose access on their last working day, before the exit conversation ends
rather than at the end of the following week.

## Incidents

Anyone who suspects a security incident reports it to Engineering immediately,
and reports it as a suspicion rather than waiting until they are certain. We
would rather investigate ten false alarms than learn about the eleventh from a
customer.

Engineering owns the response: contain, assess what data was reachable, notify
Leadership, and — where personal data was exposed — notify the affected
customers and the relevant regulator inside 72 hours. Notification is not
optional and is not a decision made by the engineer who found the problem.

Every incident gets a written postmortem, published internally, blameless in
tone and specific in its actions. A postmortem naming no owner and no date for
its actions is not finished.

## Third parties and subprocessors

Vendors that process customer data on our behalf are reviewed before they are
adopted and annually thereafter, and the current list is published in our trust
documentation for customers. A new subprocessor requires Engineering and
Leadership sign-off; adding one because a project is in a hurry is exactly the
decision this clause exists to slow down.
