-- psql reads the container environment without interpolating secrets in shell commands.
\getenv app_password POSTGRES_APP_PASSWORD
CREATE ROLE agentflow_app WITH LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT USAGE ON SCHEMA public TO agentflow_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
