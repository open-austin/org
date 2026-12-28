# Calendar sync
Copies events that `admin@open-austin.org` is invited to onto the public Open Austin Events calendar. To put a meeting on the public calendar, invite `admin@open-austin.org` to it.

It is a Google Apps Script project, [Open Austin Calendar Sync](https://script.google.com/home/projects/1pcvuYHw13J3-g6e_hAkxD5U_imQjw8Uj68uL8E-atWFXUxxEuC1j-ZXI/edit), owned by `admin@open-austin.org`. Sign in as that account to open it. The code here is a copy for reading and review. The project does not update from this repository, so paste any change into the project and keep the two the same.

## How it runs
A time-based trigger in the project runs `syncAdminInvitesToOpenAustinEvents`. Each run looks 14 days back and 180 days ahead. It also updates copies when the original changes, and removes duplicates and copies whose original is gone. The settings at the top of [Code.gs](Code.gs) control those limits.

## If an event is missing
Check that `admin@open-austin.org` was invited, then look at Executions in the Apps Script project for errors.
