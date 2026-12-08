# Items for professional review

The portal is being built without an attorney or accountant for now. Each choice
below was made by the build team's best judgment and must be reviewed before or
soon after real clients use the feature. Add to this list whenever a legal, tax
or compliance choice is made.

| # | Area | Choice made | Reviewer | Status |
|---|------|-------------|----------|--------|
| 1 | Data access | Team members can view a client's data only through the permission rules in `supabase/migrations/*_permission_core.sql`; every view-as session and credential reveal is logged and visible to the client's Owner. | Attorney | To review |
| 2 | Records | The audit log is kept 7 years and can never be edited. Other client data is kept 2 years after work ends. | Attorney, accountant | To review |
| 3 | Sales tax | Invoices carry no sales tax at launch; Stripe Tax can be switched on later. | Accountant | To review |
| 4 | Audit log contents | Row-change audit entries copy the whole row (before and after) into the 7-year audit log, including emails and IP addresses on leads and subscribers. Planned fix: keep only changed column names and ids for tables with personal contact data. | Attorney | To fix, then review |
| 5 | Approval evidence | Approval decisions record the first `x-forwarded-for` address as the client's IP. Behind Supabase's proxy this is normally right but a client could prepend a fake value. Planned fix: read the address Supabase's edge sets. | Attorney | To fix, then review |
| 6 | Client two-factor | Clients who turn on two-factor are asked for the code at sign-in, but the database does not yet require it for their data (only for staff). An organization-level "require two-factor" setting comes later. | Attorney | To review |
