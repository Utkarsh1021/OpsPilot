# Pinned Nagios Core 4.5.12 + Monitoring Plugins 2.5
FROM jasonrivers/nagios@sha256:fee9cd6a2933e790dde613d70c3a603f96978d65fa6bbc3d617fce807e00f2e2

# Configure Apache to listen on internal port 8080 (matching http://nagios:8080/)
RUN sed -i 's/^Listen 80$/Listen 8080/' /etc/apache2/ports.conf \
    && sed -i 's/<VirtualHost \*:80>/<VirtualHost *:8080>/' /etc/apache2/sites-available/000-default.conf \
    && sed -i 's/<VirtualHost \*:80>/<VirtualHost *:8080>/' /etc/apache2/sites-enabled/000-default.conf \
    && sed -E -i 's/^([[:space:]]*check_command[[:space:]]*)check_http[[:space:]]*$/\1check_http!-p 8080 -a $USER10$:$USER11$/' /opt/nagios/etc/objects/localhost.cfg \
    && printf '\n<Location /cgi-bin/cmd.cgi>\n    Require all denied\n</Location>\n' >> /etc/apache2/sites-enabled/000-default.conf

COPY entrypoint.sh /usr/local/bin/opspilot-nagios-entrypoint.sh
RUN chmod 0755 /usr/local/bin/opspilot-nagios-entrypoint.sh

EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/opspilot-nagios-entrypoint.sh"]
CMD ["/usr/local/bin/start_nagios"]
