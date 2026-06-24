"""Lumare scheduler — background tasks (scanner cron, agent cron, etc)."""
from backend.scheduler.scanner_cron import (
    start_scanner_cron,
    stop_scanner_cron,
    run_scanner_once,
    load_cron_config,
    save_cron_config,
    get_cron_status,
)
from backend.scheduler.agent_cron import (
    start_agent_cron,
    stop_agent_cron,
    run_schedule_once as run_agent_schedule_once,
    load_config as load_agent_schedules,
    save_config as save_agent_schedules,
    get_status as get_agent_cron_status,
    load_recent_log as load_agent_cron_log,
    parse_severity as parse_agent_severity,
)
from backend.scheduler.options_cron import (
    start_options_cron,
    stop_options_cron,
    run_daily_pick_log_once,
    run_daily_pnl_resolve_once,
    load_options_cron_config,
    save_options_cron_config,
)

__all__ = [
    # scanner
    "start_scanner_cron",
    "stop_scanner_cron",
    "run_scanner_once",
    "load_cron_config",
    "save_cron_config",
    "get_cron_status",
    # agents (Phase 3)
    "start_agent_cron",
    "stop_agent_cron",
    "run_agent_schedule_once",
    "load_agent_schedules",
    "save_agent_schedules",
    "get_agent_cron_status",
    "load_agent_cron_log",
    "parse_agent_severity",
    # options (daily pick-log + P&L resolver)
    "start_options_cron",
    "stop_options_cron",
    "run_daily_pick_log_once",
    "run_daily_pnl_resolve_once",
    "load_options_cron_config",
    "save_options_cron_config",
]
