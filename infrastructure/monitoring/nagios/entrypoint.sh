#!/usr/bin/env bash
set -euo pipefail

HTPASSWD_FILE="/opt/nagios/etc/htpasswd.users"
CGI_CFG="/opt/nagios/etc/cgi.cfg"
NAGIOS_CFG="/opt/nagios/etc/nagios.cfg"
RESOURCE_CFG="/opt/nagios/etc/resource.cfg"

RO_USER="${NAGIOS_USER:-opspilot_ro}"
RO_PASS="${NAGIOS_PASSWORD:-}"

if [[ -z "${RO_PASS}" ]]; then
  echo "ERROR: NAGIOS_PASSWORD must be set for authenticated read-only Nagios access." >&2
  exit 1
fi

# Create clean htpasswd file with only the configured read-only user (no default nagiosadmin/nagios)
htpasswd -bc "${HTPASSWD_FILE}" "${RO_USER}" "${RO_PASS}" >/dev/null 2>&1
chown nagios:nagios "${HTPASSWD_FILE}"
chmod 0640 "${HTPASSWD_FILE}"

# Provide read-only credentials to Nagios plugin macros ($USER10$/$USER11$) via restricted resource.cfg
sed -i '/^\$USER10\$=/d;/^\$USER11\$=/d' "${RESOURCE_CFG}"
printf '\n$USER10$=%s\n$USER11$=%s\n' "${RO_USER}" "${RO_PASS}" >> "${RESOURCE_CFG}"
chown nagios:nagios "${RESOURCE_CFG}"
chmod 0640 "${RESOURCE_CFG}"

# Ensure default localhost HTTP check targets internal Apache port 8080 with Basic Auth macros
sed -E -i 's/^([[:space:]]*check_command[[:space:]]*)check_http[[:space:]]*$/\1check_http!-p 8080 -a $USER10$:$USER11$/' /opt/nagios/etc/objects/localhost.cfg

# Restrict CGI access strictly to read-only status/config endpoints (no command execution)
sed -i \
  -e "s/^authorized_for_system_information=.*/authorized_for_system_information=${RO_USER}/" \
  -e "s/^authorized_for_configuration_information=.*/authorized_for_configuration_information=${RO_USER}/" \
  -e "s/^authorized_for_all_services=.*/authorized_for_all_services=${RO_USER}/" \
  -e "s/^authorized_for_all_hosts=.*/authorized_for_all_hosts=${RO_USER}/" \
  -e "s/^authorized_for_system_commands=.*/authorized_for_system_commands=/" \
  -e "s/^authorized_for_all_service_commands=.*/authorized_for_all_service_commands=/" \
  -e "s/^authorized_for_all_host_commands=.*/authorized_for_all_host_commands=/" \
  "${CGI_CFG}"

# Validate Nagios configuration before startup
/opt/nagios/bin/nagios -v "${NAGIOS_CFG}"

exec "$@"
