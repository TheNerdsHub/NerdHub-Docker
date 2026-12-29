#!/usr/bin/env python3
"""Check a running NerdHub Compose app and its Authentik directory without printing identities or settings."""
import argparse
import http.client
import json
import ssl
import subprocess
import sys
from urllib.parse import urlsplit
from uuid import UUID


SETTINGS = {
    "Auth__Authority": "OIDC_AUTHORITY",
    "Authentik__Token": "AUTHENTIK_DIRECTORY_TOKEN",
    "Authentik__GroupId": "AUTHENTIK_MEMBER_GROUP_ID",
    "Authentik__SubjectMode": "AUTHENTIK_SUBJECT_MODE",
}


class CheckError(Exception):
    pass


def compose(*args):
    # Capture both streams. Compose can include configuration values in error messages.
    try:
        return subprocess.run(["docker", "compose", *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              stdin=subprocess.DEVNULL, check=True, timeout=20).stdout
    except (OSError, subprocess.SubprocessError):
        raise CheckError("Cannot read Compose settings. Run from the deployment folder with app running.") from None


def app_settings():
    planned = json.loads(compose("config", "--format", "json"))["services"]["app"]["environment"]
    # Only the four fields used by this check leave the container, through a private pipe.
    command = r'printf "%s\000" ' + " ".join('"$' + name + '"' for name in SETTINGS)
    fields = compose("exec", "-T", "app", "sh", "-c", command).decode().split("\0")
    if len(fields) != len(SETTINGS) + 1 or fields[-1]:
        raise CheckError("Unexpected app environment response.")
    actual = dict(zip(SETTINGS, fields))
    changed = [label for key, label in SETTINGS.items() if actual[key] != (planned.get(key) or "")]
    if changed:
        raise CheckError("Running app differs from Compose for " + ", ".join(changed)
                         + ". Check overrides and recreate app before retrying.")
    print("Running directory settings match Compose.")
    return actual


def api(origin, token, path):
    # Never accept a URL from an API response. No redirects, cookies or alternate token destinations.
    connection = http.client.HTTPSConnection(origin.hostname, origin.port, timeout=10, context=ssl.create_default_context())
    try:
        connection.request("GET", "/api/v3/core/" + path, headers={"Authorization": "Bearer " + token})
        response = connection.getresponse()
        if response.status != 200:
            return response.status, None
        data = response.read(4 * 1024 * 1024 + 1)
        if len(data) > 4 * 1024 * 1024:
            raise CheckError("Authentik response exceeded 4 MiB.")
        return response.status, json.loads(data)
    finally:
        connection.close()


def people(get, group, filtered):
    filters = "&is_active=true&type=internal&type=external" if filtered else ""
    query = f"users/?groups_by_pk={group}{filters}&include_groups=false&include_roles=false&ordering=pk&page_size=100"
    total = active = eligible = 0
    for page in range(1, 101):
        code, data = get(f"{query}&page={page}")
        if code == 401:
            raise CheckError("Users API returned 401. Check token intent, value and expiry.")
        if code == 403:
            raise CheckError("Users API returned 403. Check the reader role's Can view user permission.")
        if code != 200:
            raise CheckError(f"Users API returned HTTP {code}. Check the group UUID and API routing.")
        for row in data["results"]:
            total += 1
            if row["is_active"] is True and row["type"] in ("internal", "external"):
                active += 1
                if any(UUID(value) == group for value in row["groups"]):
                    eligible += 1
        paging = data["pagination"]
        if not paging["next"] and paging.get("count", total) == total:
            return total, active, eligible
        if paging["next"] != page + 1 or not data["results"]:
            break
    raise CheckError("Authentik returned incomplete or inconsistent pages.")


def check(settings, reader=None, expected_group=None):
    origin = urlsplit(settings["Auth__Authority"].strip())
    token = settings["Authentik__Token"].strip()
    if origin.scheme != "https" or not origin.hostname or origin.username is not None or origin.query or origin.fragment:
        raise CheckError("Check OIDC_AUTHORITY. An HTTPS issuer is required.")
    if not token or any(not 33 <= ord(c) <= 126 for c in token):
        raise CheckError("The directory token is missing or malformed.")
    try:
        group = UUID(settings["Authentik__GroupId"].strip())
    except ValueError:
        raise CheckError("The configured member group must be a UUID.") from None
    if not group.int or (expected_group and group != expected_group):
        raise CheckError("Check the running member group UUID against the group you selected in Authentik.")
    if expected_group:
        print("Member group matches the supplied UUID.")
    if settings["Authentik__SubjectMode"].strip() not in ("", "hashed_user_id", "user_id", "user_uuid"):
        raise CheckError("Unsupported subject mode. Compare the setting with the existing OIDC provider.")

    def get(path):
        return api(origin, token, path)

    code, me = get("users/me/")
    if code == 200:
        owner = me["user"]
        print("Token belongs to a service account:", "yes" if owner["type"] == "service_account" else "no")
        if reader:
            print("Token owner matches the expected reader:", "yes" if owner["username"] == reader else "no")
    else:
        print(f"Token owner check returned HTTP {code}.")

    exact = people(get, group, True)
    basic = people(get, group, False)
    for name, (total, active, eligible) in [("NerdHub query", exact), ("Group-only query", basic)]:
        print(f"{name} · visible={total} active_people={active} active_direct_members={eligible}")
    if exact[2] < basic[2]:
        print("The group-only query found more eligible members. Retry and check API version and proxy query handling.")
    elif exact[2] < exact[1]:
        print("Some active users lacked a matching direct group ID. Check the group UUID and API response format.")
    elif exact[2] <= 1:
        print("Check the member group UUID, direct membership and the reader's access to each missing user.")
    else:
        print("The running settings returned several members. Refresh Link Profiles and check the deployment serving the browser.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reader", help="expected service account username, never a password or token")
    parser.add_argument("--group-id", type=UUID, help="optional expected member group UUID from Authentik")
    args = parser.parse_args()
    try:
        check(app_settings(), args.reader, args.group_id)
    except CheckError as error:
        sys.exit(str(error))
    except (OSError, http.client.HTTPException):
        sys.exit("Could not reach Authentik from this host over HTTPS. Check DNS, routing and TLS trust.")
    except (LookupError, ValueError, TypeError, AttributeError):
        sys.exit("The deployment settings or Authentik response had an unexpected format.")


if __name__ == "__main__":
    main()
