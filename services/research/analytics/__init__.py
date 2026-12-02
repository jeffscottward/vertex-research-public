"""Cross-asset research analytics and signal evaluation (research only).

``ports.SeriesAnalytics`` and ``ports.SignalEvaluation`` are the ports.
``gs_quant_backend.GsQuantAnalytics`` wraps the offline part of Goldman Sachs
gs-quant 2.2.4 (optional, lazy import). ``ml4t_backend.Ml4tSeriesAnalytics``
and ``ml4t_backend.Ml4tSignalEvaluation`` wrap ``empyrical-reloaded`` 0.7.3 and
``alphalens-reloaded`` 0.5.1 (optional, lazy import). ``report`` builds the
Core 7 risk table through ``SeriesAnalytics``. No module here calls Marquee, a
broker, a model or the network, and no result grants trading authority. See
``docs/vertex-rebuild/gs-quant.md`` and ``docs/vertex-rebuild/ml4t-stats.md``.
"""
