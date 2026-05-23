"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import { Card } from "@/components/ui/Card";
import {
  Calendar,
  Clock,
  ChevronLeft,
  ChevronRight,
  Filter,
  TrendingUp,
  Briefcase,
  DollarSign,
  BarChart3,
  AlertTriangle,
  Flame,
  Zap,
  Target,
  List,
  Grid3X3,
  X,
  Plus,
  Trash2,
} from "lucide-react";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

type Impact = "HIGH" | "MEDIUM" | "LOW";
type EventType = "FOMC" | "Economic Data" | "Earnings";

interface CalendarEvent {
  id: string;
  date: string;        // YYYY-MM-DD
  time: string;        // HH:mm ET or BMO/AMC
  name: string;
  impact: Impact;
  type: EventType;
  description: string;
  previous?: string;
  forecast?: string;
  actual?: string;
  ticker?: string;
  custom?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Comprehensive 2026 Q1-Q2 Economic Event Data                       */
/* ------------------------------------------------------------------ */

const FOMC_EVENTS: CalendarEvent[] = [
  { id: "fomc-01", date: "2026-01-29", time: "14:00", name: "FOMC Rate Decision", impact: "HIGH", type: "FOMC", description: "Federal Open Market Committee interest rate decision and policy statement. January meeting conclusion.", previous: "4.25-4.50%", forecast: "4.25-4.50%", actual: "4.25-4.50%" },
  { id: "fomc-02", date: "2026-03-19", time: "14:00", name: "FOMC Rate Decision + SEP", impact: "HIGH", type: "FOMC", description: "FOMC rate decision with Summary of Economic Projections (dot plot) and press conference.", previous: "4.25-4.50%", forecast: "4.00-4.25%", actual: "4.00-4.25%" },
  { id: "fomc-03", date: "2026-05-07", time: "14:00", name: "FOMC Rate Decision", impact: "HIGH", type: "FOMC", description: "Federal Open Market Committee interest rate decision and policy statement. May meeting.", previous: "4.00-4.25%", forecast: "4.00-4.25%" },
  { id: "fomc-04", date: "2026-06-18", time: "14:00", name: "FOMC Rate Decision + SEP", impact: "HIGH", type: "FOMC", description: "FOMC rate decision with updated Summary of Economic Projections and press conference.", previous: "4.00-4.25%", forecast: "3.75-4.00%" },
  { id: "fomc-05", date: "2026-07-30", time: "14:00", name: "FOMC Rate Decision", impact: "HIGH", type: "FOMC", description: "Federal Open Market Committee interest rate decision and policy statement. July meeting.", forecast: "3.75-4.00%" },
  { id: "fomc-06", date: "2026-09-17", time: "14:00", name: "FOMC Rate Decision + SEP", impact: "HIGH", type: "FOMC", description: "FOMC rate decision with Summary of Economic Projections and press conference.", forecast: "3.50-3.75%" },
  { id: "fomc-07", date: "2026-10-29", time: "14:00", name: "FOMC Rate Decision", impact: "HIGH", type: "FOMC", description: "Federal Open Market Committee interest rate decision and policy statement. October meeting.", forecast: "3.50-3.75%" },
  { id: "fomc-08", date: "2026-12-17", time: "14:00", name: "FOMC Rate Decision + SEP", impact: "HIGH", type: "FOMC", description: "FOMC rate decision with Summary of Economic Projections and press conference.", forecast: "3.25-3.50%" },
  // FOMC Minutes
  { id: "fomc-min-01", date: "2026-02-19", time: "14:00", name: "FOMC Minutes (Jan)", impact: "MEDIUM", type: "FOMC", description: "Minutes from the January 28-29 FOMC meeting." },
  { id: "fomc-min-02", date: "2026-04-09", time: "14:00", name: "FOMC Minutes (Mar)", impact: "MEDIUM", type: "FOMC", description: "Minutes from the March 18-19 FOMC meeting." },
  { id: "fomc-min-03", date: "2026-05-28", time: "14:00", name: "FOMC Minutes (May)", impact: "MEDIUM", type: "FOMC", description: "Minutes from the May 6-7 FOMC meeting." },
];

const NFP_EVENTS: CalendarEvent[] = [
  { id: "nfp-01", date: "2026-01-02", time: "08:30", name: "Nonfarm Payrolls (Dec)", impact: "HIGH", type: "Economic Data", description: "U.S. Bureau of Labor Statistics monthly employment report for December 2025.", previous: "227K", forecast: "160K", actual: "256K" },
  { id: "nfp-02", date: "2026-02-06", time: "08:30", name: "Nonfarm Payrolls (Jan)", impact: "HIGH", type: "Economic Data", description: "Monthly employment report for January 2026.", previous: "256K", forecast: "170K", actual: "143K" },
  { id: "nfp-03", date: "2026-03-06", time: "08:30", name: "Nonfarm Payrolls (Feb)", impact: "HIGH", type: "Economic Data", description: "Monthly employment report for February 2026.", previous: "143K", forecast: "160K", actual: "151K" },
  { id: "nfp-04", date: "2026-04-03", time: "08:30", name: "Nonfarm Payrolls (Mar)", impact: "HIGH", type: "Economic Data", description: "Monthly employment report for March 2026.", previous: "151K", forecast: "140K" },
  { id: "nfp-05", date: "2026-05-01", time: "08:30", name: "Nonfarm Payrolls (Apr)", impact: "HIGH", type: "Economic Data", description: "Monthly employment report for April 2026.", forecast: "155K" },
  { id: "nfp-06", date: "2026-06-05", time: "08:30", name: "Nonfarm Payrolls (May)", impact: "HIGH", type: "Economic Data", description: "Monthly employment report for May 2026.", forecast: "150K" },
];

const CPI_EVENTS: CalendarEvent[] = [
  { id: "cpi-01", date: "2026-01-14", time: "08:30", name: "CPI (Dec YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for December 2025.", previous: "2.7%", forecast: "2.9%", actual: "2.9%" },
  { id: "cpi-02", date: "2026-02-12", time: "08:30", name: "CPI (Jan YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for January 2026.", previous: "2.9%", forecast: "2.9%", actual: "3.0%" },
  { id: "cpi-03", date: "2026-03-11", time: "08:30", name: "CPI (Feb YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for February 2026.", previous: "3.0%", forecast: "2.9%", actual: "2.8%" },
  { id: "cpi-04", date: "2026-04-10", time: "08:30", name: "CPI (Mar YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for March 2026.", previous: "2.8%", forecast: "2.6%" },
  { id: "cpi-05", date: "2026-05-12", time: "08:30", name: "CPI (Apr YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for April 2026.", forecast: "2.5%" },
  { id: "cpi-06", date: "2026-06-10", time: "08:30", name: "CPI (May YoY)", impact: "HIGH", type: "Economic Data", description: "Consumer Price Index year-over-year for May 2026.", forecast: "2.4%" },
  // Core CPI
  { id: "ccpi-01", date: "2026-01-14", time: "08:30", name: "Core CPI (Dec YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI excludes food and energy, year-over-year.", previous: "3.3%", forecast: "3.3%", actual: "3.2%" },
  { id: "ccpi-02", date: "2026-02-12", time: "08:30", name: "Core CPI (Jan YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI year-over-year for January 2026.", previous: "3.2%", forecast: "3.1%", actual: "3.3%" },
  { id: "ccpi-03", date: "2026-03-11", time: "08:30", name: "Core CPI (Feb YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI year-over-year for February 2026.", previous: "3.3%", forecast: "3.2%", actual: "3.1%" },
  { id: "ccpi-04", date: "2026-04-10", time: "08:30", name: "Core CPI (Mar YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI year-over-year for March 2026.", previous: "3.1%", forecast: "3.0%" },
  { id: "ccpi-05", date: "2026-05-12", time: "08:30", name: "Core CPI (Apr YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI year-over-year for April 2026.", forecast: "2.9%" },
  { id: "ccpi-06", date: "2026-06-10", time: "08:30", name: "Core CPI (May YoY)", impact: "HIGH", type: "Economic Data", description: "Core CPI year-over-year for May 2026.", forecast: "2.8%" },
];

const PCE_EVENTS: CalendarEvent[] = [
  { id: "pce-01", date: "2026-01-30", time: "08:30", name: "PCE Price Index (Dec)", impact: "HIGH", type: "Economic Data", description: "Personal Consumption Expenditures price index. The Fed's preferred inflation gauge.", previous: "2.4%", forecast: "2.6%", actual: "2.6%" },
  { id: "pce-02", date: "2026-02-27", time: "08:30", name: "PCE Price Index (Jan)", impact: "HIGH", type: "Economic Data", description: "PCE price index year-over-year for January 2026.", previous: "2.6%", forecast: "2.5%", actual: "2.5%" },
  { id: "pce-03", date: "2026-03-27", time: "08:30", name: "PCE Price Index (Feb)", impact: "HIGH", type: "Economic Data", description: "PCE price index year-over-year for February 2026.", previous: "2.5%", forecast: "2.5%" },
  { id: "pce-04", date: "2026-04-30", time: "08:30", name: "PCE Price Index (Mar)", impact: "HIGH", type: "Economic Data", description: "PCE price index year-over-year for March 2026.", forecast: "2.4%" },
  { id: "pce-05", date: "2026-05-29", time: "08:30", name: "PCE Price Index (Apr)", impact: "HIGH", type: "Economic Data", description: "PCE price index year-over-year for April 2026.", forecast: "2.3%" },
  { id: "pce-06", date: "2026-06-26", time: "08:30", name: "PCE Price Index (May)", impact: "HIGH", type: "Economic Data", description: "PCE price index year-over-year for May 2026.", forecast: "2.2%" },
  // Core PCE
  { id: "cpce-01", date: "2026-01-30", time: "08:30", name: "Core PCE (Dec)", impact: "HIGH", type: "Economic Data", description: "Core PCE excludes food and energy. Fed's primary inflation target metric.", previous: "2.8%", forecast: "2.8%", actual: "2.8%" },
  { id: "cpce-02", date: "2026-02-27", time: "08:30", name: "Core PCE (Jan)", impact: "HIGH", type: "Economic Data", description: "Core PCE year-over-year for January.", previous: "2.8%", forecast: "2.7%", actual: "2.6%" },
  { id: "cpce-03", date: "2026-03-27", time: "08:30", name: "Core PCE (Feb)", impact: "HIGH", type: "Economic Data", description: "Core PCE year-over-year for February.", previous: "2.6%", forecast: "2.7%" },
  { id: "cpce-04", date: "2026-04-30", time: "08:30", name: "Core PCE (Mar)", impact: "HIGH", type: "Economic Data", description: "Core PCE year-over-year for March.", forecast: "2.5%" },
  { id: "cpce-05", date: "2026-05-29", time: "08:30", name: "Core PCE (Apr)", impact: "HIGH", type: "Economic Data", description: "Core PCE year-over-year for April.", forecast: "2.4%" },
  { id: "cpce-06", date: "2026-06-26", time: "08:30", name: "Core PCE (May)", impact: "HIGH", type: "Economic Data", description: "Core PCE year-over-year for May.", forecast: "2.3%" },
];

const OTHER_ECON_EVENTS: CalendarEvent[] = [
  // ISM PMI
  { id: "ism-01", date: "2026-01-05", time: "10:00", name: "ISM Manufacturing PMI (Dec)", impact: "HIGH", type: "Economic Data", description: "Institute for Supply Management manufacturing index.", previous: "48.4", forecast: "48.2", actual: "49.3" },
  { id: "ism-02", date: "2026-02-02", time: "10:00", name: "ISM Manufacturing PMI (Jan)", impact: "HIGH", type: "Economic Data", description: "ISM manufacturing index for January.", previous: "49.3", forecast: "49.5", actual: "50.9" },
  { id: "ism-03", date: "2026-03-02", time: "10:00", name: "ISM Manufacturing PMI (Feb)", impact: "HIGH", type: "Economic Data", description: "ISM manufacturing index for February.", previous: "50.9", forecast: "50.5", actual: "50.3" },
  { id: "ism-04", date: "2026-04-01", time: "10:00", name: "ISM Manufacturing PMI (Mar)", impact: "HIGH", type: "Economic Data", description: "ISM manufacturing index for March.", previous: "50.3", forecast: "50.5" },
  { id: "ism-05", date: "2026-05-01", time: "10:00", name: "ISM Manufacturing PMI (Apr)", impact: "HIGH", type: "Economic Data", description: "ISM manufacturing index for April.", forecast: "50.8" },
  // GDP
  { id: "gdp-01", date: "2026-01-29", time: "08:30", name: "GDP Q4 Advance", impact: "HIGH", type: "Economic Data", description: "Advance estimate of Q4 2025 GDP annualized growth rate.", previous: "3.1%", forecast: "2.3%", actual: "2.3%" },
  { id: "gdp-02", date: "2026-03-26", time: "08:30", name: "GDP Q4 Third Estimate", impact: "MEDIUM", type: "Economic Data", description: "Third and final estimate of Q4 2025 GDP.", previous: "2.3%", forecast: "2.4%", actual: "2.4%" },
  { id: "gdp-03", date: "2026-04-29", time: "08:30", name: "GDP Q1 Advance", impact: "HIGH", type: "Economic Data", description: "Advance estimate of Q1 2026 GDP annualized growth rate.", forecast: "2.0%" },
  // Consumer Confidence / Sentiment
  { id: "cc-01", date: "2026-01-27", time: "10:00", name: "Consumer Confidence (Jan)", impact: "MEDIUM", type: "Economic Data", description: "Conference Board Consumer Confidence Index.", previous: "104.7", forecast: "105.6", actual: "104.1" },
  { id: "cc-02", date: "2026-02-24", time: "10:00", name: "Consumer Confidence (Feb)", impact: "MEDIUM", type: "Economic Data", description: "Conference Board Consumer Confidence Index.", previous: "104.1", forecast: "102.5", actual: "98.3" },
  { id: "cc-03", date: "2026-03-25", time: "10:00", name: "Consumer Confidence (Mar)", impact: "MEDIUM", type: "Economic Data", description: "Conference Board Consumer Confidence Index.", previous: "98.3", forecast: "94.0", actual: "92.9" },
  { id: "cc-04", date: "2026-04-28", time: "10:00", name: "Consumer Confidence (Apr)", impact: "MEDIUM", type: "Economic Data", description: "Conference Board Consumer Confidence Index.", forecast: "94.0" },
  // Jobless Claims (weekly - select dates)
  { id: "jc-01", date: "2026-04-02", time: "08:30", name: "Initial Jobless Claims", impact: "MEDIUM", type: "Economic Data", description: "Weekly initial unemployment insurance claims.", previous: "224K", forecast: "220K" },
  { id: "jc-02", date: "2026-04-09", time: "08:30", name: "Initial Jobless Claims", impact: "MEDIUM", type: "Economic Data", description: "Weekly initial unemployment insurance claims.", forecast: "218K" },
  { id: "jc-03", date: "2026-04-16", time: "08:30", name: "Initial Jobless Claims", impact: "MEDIUM", type: "Economic Data", description: "Weekly initial unemployment insurance claims.", forecast: "215K" },
  { id: "jc-04", date: "2026-04-23", time: "08:30", name: "Initial Jobless Claims", impact: "MEDIUM", type: "Economic Data", description: "Weekly initial unemployment insurance claims.", forecast: "217K" },
  { id: "jc-05", date: "2026-04-30", time: "08:30", name: "Initial Jobless Claims", impact: "MEDIUM", type: "Economic Data", description: "Weekly initial unemployment insurance claims.", forecast: "219K" },
  // Retail Sales
  { id: "rs-01", date: "2026-01-16", time: "08:30", name: "Retail Sales (Dec)", impact: "MEDIUM", type: "Economic Data", description: "Monthly advance retail and food services sales.", previous: "0.7%", forecast: "0.6%", actual: "0.4%" },
  { id: "rs-02", date: "2026-02-14", time: "08:30", name: "Retail Sales (Jan)", impact: "MEDIUM", type: "Economic Data", description: "Monthly advance retail sales.", previous: "0.4%", forecast: "0.0%", actual: "-0.9%" },
  { id: "rs-03", date: "2026-03-17", time: "08:30", name: "Retail Sales (Feb)", impact: "MEDIUM", type: "Economic Data", description: "Monthly advance retail sales.", previous: "-0.9%", forecast: "0.6%", actual: "0.2%" },
  { id: "rs-04", date: "2026-04-15", time: "08:30", name: "Retail Sales (Mar)", impact: "MEDIUM", type: "Economic Data", description: "Monthly advance retail sales.", forecast: "0.4%" },
  { id: "rs-05", date: "2026-05-15", time: "08:30", name: "Retail Sales (Apr)", impact: "MEDIUM", type: "Economic Data", description: "Monthly advance retail sales.", forecast: "0.3%" },
  // Unemployment rate
  { id: "ur-01", date: "2026-01-02", time: "08:30", name: "Unemployment Rate (Dec)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate from BLS.", previous: "4.2%", forecast: "4.2%", actual: "4.1%" },
  { id: "ur-02", date: "2026-02-06", time: "08:30", name: "Unemployment Rate (Jan)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate.", previous: "4.1%", forecast: "4.1%", actual: "4.0%" },
  { id: "ur-03", date: "2026-03-06", time: "08:30", name: "Unemployment Rate (Feb)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate.", previous: "4.0%", forecast: "4.0%", actual: "4.1%" },
  { id: "ur-04", date: "2026-04-03", time: "08:30", name: "Unemployment Rate (Mar)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate.", previous: "4.1%", forecast: "4.1%" },
  { id: "ur-05", date: "2026-05-01", time: "08:30", name: "Unemployment Rate (Apr)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate.", forecast: "4.1%" },
  { id: "ur-06", date: "2026-06-05", time: "08:30", name: "Unemployment Rate (May)", impact: "HIGH", type: "Economic Data", description: "U.S. unemployment rate.", forecast: "4.0%" },
  // PPI
  { id: "ppi-01", date: "2026-01-14", time: "08:30", name: "PPI (Dec MoM)", impact: "MEDIUM", type: "Economic Data", description: "Producer Price Index monthly change.", previous: "0.4%", forecast: "0.3%", actual: "0.2%" },
  { id: "ppi-02", date: "2026-04-10", time: "08:30", name: "PPI (Mar MoM)", impact: "MEDIUM", type: "Economic Data", description: "Producer Price Index monthly change.", previous: "0.0%", forecast: "0.3%" },
  { id: "ppi-03", date: "2026-05-13", time: "08:30", name: "PPI (Apr MoM)", impact: "MEDIUM", type: "Economic Data", description: "Producer Price Index monthly change.", forecast: "0.2%" },
  // JOLTS
  { id: "jolts-01", date: "2026-04-01", time: "10:00", name: "JOLTS Job Openings (Feb)", impact: "MEDIUM", type: "Economic Data", description: "Job Openings and Labor Turnover Survey.", previous: "7.74M", forecast: "7.70M" },
  { id: "jolts-02", date: "2026-05-06", time: "10:00", name: "JOLTS Job Openings (Mar)", impact: "MEDIUM", type: "Economic Data", description: "Job Openings and Labor Turnover Survey.", forecast: "7.65M" },
  // ADP
  { id: "adp-01", date: "2026-04-02", time: "08:15", name: "ADP Employment (Mar)", impact: "MEDIUM", type: "Economic Data", description: "ADP National Employment Report. Private sector jobs.", previous: "77K", forecast: "120K" },
  { id: "adp-02", date: "2026-04-29", time: "08:15", name: "ADP Employment (Apr)", impact: "MEDIUM", type: "Economic Data", description: "ADP National Employment Report.", forecast: "135K" },
  // Durable Goods
  { id: "dg-01", date: "2026-03-26", time: "08:30", name: "Durable Goods Orders (Feb)", impact: "MEDIUM", type: "Economic Data", description: "New orders for manufactured durable goods.", previous: "3.2%", forecast: "-1.0%" },
  { id: "dg-02", date: "2026-04-24", time: "08:30", name: "Durable Goods Orders (Mar)", impact: "MEDIUM", type: "Economic Data", description: "New orders for manufactured durable goods.", forecast: "0.5%" },
];

const EARNINGS_EVENTS: CalendarEvent[] = [
  // Q4 2025 Earnings (reported in Q1 2026)
  { id: "earn-aapl-q4", date: "2026-01-29", time: "AMC", name: "AAPL Q4 Earnings", impact: "HIGH", type: "Earnings", description: "Apple Inc. Q4 FY2026 (Oct-Dec 2025) earnings report.", ticker: "AAPL", previous: "EPS $2.40", forecast: "EPS $2.36", actual: "EPS $2.40" },
  { id: "earn-msft-q4", date: "2026-01-28", time: "AMC", name: "MSFT Q2 Earnings", impact: "HIGH", type: "Earnings", description: "Microsoft Q2 FY2026 (Oct-Dec 2025) earnings report.", ticker: "MSFT", previous: "EPS $3.30", forecast: "EPS $3.11", actual: "EPS $3.23" },
  { id: "earn-meta-q4", date: "2026-01-29", time: "AMC", name: "META Q4 Earnings", impact: "HIGH", type: "Earnings", description: "Meta Platforms Q4 2025 earnings report.", ticker: "META", previous: "EPS $6.03", forecast: "EPS $6.77", actual: "EPS $8.02" },
  { id: "earn-tsla-q4", date: "2026-01-29", time: "AMC", name: "TSLA Q4 Earnings", impact: "HIGH", type: "Earnings", description: "Tesla Q4 2025 earnings report.", ticker: "TSLA", previous: "EPS $0.72", forecast: "EPS $0.76", actual: "EPS $0.73" },
  { id: "earn-amzn-q4", date: "2026-02-05", time: "AMC", name: "AMZN Q4 Earnings", impact: "HIGH", type: "Earnings", description: "Amazon Q4 2025 earnings report.", ticker: "AMZN", previous: "EPS $1.43", forecast: "EPS $1.49", actual: "EPS $1.86" },
  { id: "earn-googl-q4", date: "2026-02-04", time: "AMC", name: "GOOGL Q4 Earnings", impact: "HIGH", type: "Earnings", description: "Alphabet Q4 2025 earnings report.", ticker: "GOOGL", previous: "EPS $2.12", forecast: "EPS $2.13", actual: "EPS $2.15" },
  { id: "earn-nvda-q4", date: "2026-02-26", time: "AMC", name: "NVDA Q4 Earnings", impact: "HIGH", type: "Earnings", description: "NVIDIA Q4 FY2026 (Nov-Jan) earnings report.", ticker: "NVDA", previous: "EPS $0.81", forecast: "EPS $0.85", actual: "EPS $0.89" },
  // Bank earnings Q1
  { id: "earn-jpm-q1", date: "2026-04-14", time: "BMO", name: "JPM Q1 Earnings", impact: "HIGH", type: "Earnings", description: "JPMorgan Chase Q1 2026 earnings report.", ticker: "JPM", forecast: "EPS $4.61" },
  { id: "earn-wfc-q1", date: "2026-04-14", time: "BMO", name: "WFC Q1 Earnings", impact: "MEDIUM", type: "Earnings", description: "Wells Fargo Q1 2026 earnings report.", ticker: "WFC", forecast: "EPS $1.24" },
  { id: "earn-gs-q1", date: "2026-04-15", time: "BMO", name: "GS Q1 Earnings", impact: "MEDIUM", type: "Earnings", description: "Goldman Sachs Q1 2026 earnings report.", ticker: "GS", forecast: "EPS $12.35" },
  // Q1 2026 Earnings (reported Apr-May 2026) — Mag 7
  { id: "earn-tsla-q1", date: "2026-04-22", time: "AMC", name: "TSLA Q1 Earnings", impact: "HIGH", type: "Earnings", description: "Tesla Q1 2026 earnings report.", ticker: "TSLA", forecast: "EPS $0.45" },
  { id: "earn-meta-q1", date: "2026-04-22", time: "AMC", name: "META Q1 Earnings", impact: "HIGH", type: "Earnings", description: "Meta Platforms Q1 2026 earnings report.", ticker: "META", forecast: "EPS $5.28" },
  { id: "earn-msft-q1", date: "2026-04-23", time: "AMC", name: "MSFT Q3 Earnings", impact: "HIGH", type: "Earnings", description: "Microsoft Q3 FY2026 (Jan-Mar) earnings report.", ticker: "MSFT", forecast: "EPS $3.22" },
  { id: "earn-googl-q1", date: "2026-04-23", time: "AMC", name: "GOOGL Q1 Earnings", impact: "HIGH", type: "Earnings", description: "Alphabet Q1 2026 earnings report.", ticker: "GOOGL", forecast: "EPS $2.12" },
  { id: "earn-aapl-q1", date: "2026-04-30", time: "AMC", name: "AAPL Q2 Earnings", impact: "HIGH", type: "Earnings", description: "Apple Q2 FY2026 (Jan-Mar) earnings report.", ticker: "AAPL", forecast: "EPS $1.62" },
  { id: "earn-amzn-q1", date: "2026-04-30", time: "AMC", name: "AMZN Q1 Earnings", impact: "HIGH", type: "Earnings", description: "Amazon Q1 2026 earnings report.", ticker: "AMZN", forecast: "EPS $1.36" },
  { id: "earn-nvda-q1", date: "2026-05-28", time: "AMC", name: "NVDA Q1 Earnings", impact: "HIGH", type: "Earnings", description: "NVIDIA Q1 FY2027 (Feb-Apr) earnings report.", ticker: "NVDA", forecast: "EPS $0.92" },
  // Other notable Q1 earnings
  { id: "earn-nflx-q1", date: "2026-04-16", time: "AMC", name: "NFLX Q1 Earnings", impact: "MEDIUM", type: "Earnings", description: "Netflix Q1 2026 earnings report.", ticker: "NFLX", forecast: "EPS $5.71" },
  { id: "earn-unh-q1", date: "2026-04-15", time: "BMO", name: "UNH Q1 Earnings", impact: "MEDIUM", type: "Earnings", description: "UnitedHealth Group Q1 2026 earnings report.", ticker: "UNH", forecast: "EPS $7.29" },
];

/* ------------------------------------------------------------------ */
/*  Merge all built-in events                                          */
/* ------------------------------------------------------------------ */

const ALL_BUILTIN_EVENTS: CalendarEvent[] = [
  ...FOMC_EVENTS,
  ...NFP_EVENTS,
  ...CPI_EVENTS,
  ...PCE_EVENTS,
  ...OTHER_ECON_EVENTS,
  ...EARNINGS_EVENTS,
].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const TODAY = new Date().toISOString().slice(0, 10);

const IMPACT_STYLES: Record<Impact, { dot: string; badge: string; border: string }> = {
  HIGH:   { dot: "bg-red-500",    badge: "bg-red-500/15 text-red-400 border border-red-500/30",    border: "border-red-500/60" },
  MEDIUM: { dot: "bg-yellow-500", badge: "bg-yellow-500/15 text-yellow-400 border border-yellow-500/30", border: "border-yellow-500/60" },
  LOW:    { dot: "bg-blue-500",   badge: "bg-blue-500/15 text-blue-400 border border-blue-500/30", border: "border-blue-500/60" },
};

const TYPE_STYLES: Record<EventType, { dot: string; color: string }> = {
  FOMC:            { dot: "bg-red-500",    color: "text-red-400" },
  "Economic Data": { dot: "bg-cyan-500",   color: "text-cyan-400" },
  Earnings:        { dot: "bg-purple-500",  color: "text-purple-400" },
};

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function fmt(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function fmtShort(dateStr: string): string {
  const d = new Date(dateStr + "T12:00:00");
  return `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;
}

function parseDateLocal(dateStr: string): Date {
  return new Date(dateStr + "T12:00:00");
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function getFirstDayOfWeek(year: number, month: number): number {
  return new Date(year, month, 1).getDay();
}

function daysUntil(dateStr: string): number {
  const target = new Date(dateStr + "T12:00:00");
  const today = new Date(TODAY + "T12:00:00");
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

const STORAGE_KEY = "lumare:calendar:custom";

function loadCustomEvents(): CalendarEvent[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveCustomEvents(events: CalendarEvent[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
}

/* ------------------------------------------------------------------ */
/*  Sub-components                                                     */
/* ------------------------------------------------------------------ */

function ImpactBadge({ impact }: { impact: Impact }) {
  return (
    <span className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${IMPACT_STYLES[impact].badge}`}>
      {impact}
    </span>
  );
}

function TypeBadge({ type }: { type: EventType }) {
  const cls = type === "FOMC"
    ? "bg-red-500/15 text-red-400 border border-red-500/30"
    : type === "Earnings"
    ? "bg-purple-500/15 text-purple-400 border border-purple-500/30"
    : "bg-cyan-500/15 text-cyan-400 border border-cyan-500/30";
  return (
    <span className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider ${cls}`}>
      {type}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/*  Event Detail Modal                                                 */
/* ------------------------------------------------------------------ */

function EventDetailModal({ event, onClose, onDelete }: { event: CalendarEvent; onClose: () => void; onDelete?: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-bg-card border border-[#222] rounded-xl w-full max-w-lg mx-4 p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between mb-4">
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-2">
              <TypeBadge type={event.type} />
              <ImpactBadge impact={event.impact} />
              {event.custom && (
                <span className="px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wider bg-green-500/15 text-green-400 border border-green-500/30">
                  Custom
                </span>
              )}
            </div>
            <h3 className="font-heading text-lg font-bold text-white">{event.name}</h3>
            {event.ticker && <span className="text-purple-400 font-bold text-sm">{event.ticker}</span>}
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-white/10 text-text-tertiary hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <div className="flex items-center gap-3 text-text-tertiary">
            <Calendar className="w-4 h-4" />
            <span>{fmtShort(event.date)} ({DAY_NAMES[parseDateLocal(event.date).getDay()]})</span>
            <Clock className="w-4 h-4 ml-2" />
            <span>{event.time} ET</span>
          </div>

          <p className="text-text-secondary leading-relaxed">{event.description}</p>

          {(event.previous || event.forecast || event.actual) && (
            <div className="grid grid-cols-3 gap-3 pt-2">
              {event.previous && (
                <div className="bg-white/[0.03] rounded-lg p-3">
                  <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Previous</div>
                  <div className="font-mono text-sm text-text-secondary">{event.previous}</div>
                </div>
              )}
              {event.forecast && (
                <div className="bg-white/[0.03] rounded-lg p-3">
                  <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Forecast</div>
                  <div className="font-mono text-sm text-yellow-400">{event.forecast}</div>
                </div>
              )}
              {event.actual ? (
                <div className="bg-white/[0.03] rounded-lg p-3">
                  <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Actual</div>
                  <div className="font-mono text-sm text-cyan-400 font-semibold">{event.actual}</div>
                </div>
              ) : (
                <div className="bg-white/[0.03] rounded-lg p-3">
                  <div className="text-[10px] text-text-tertiary uppercase tracking-wider mb-1">Actual</div>
                  <div className="font-mono text-sm text-text-tertiary/40">Pending</div>
                </div>
              )}
            </div>
          )}

          {event.date >= TODAY && (
            <div className="pt-2">
              <span className="font-mono text-xs text-cyan-400">
                {daysUntil(event.date) === 0 ? "Today" : daysUntil(event.date) === 1 ? "Tomorrow" : `${daysUntil(event.date)} days away`}
              </span>
            </div>
          )}
        </div>

        {event.custom && onDelete && (
          <div className="mt-4 pt-4 border-t border-[#222]">
            <button onClick={onDelete} className="flex items-center gap-2 px-3 py-1.5 rounded text-xs text-red-400 hover:bg-red-500/10 transition-colors">
              <Trash2 className="w-3.5 h-3.5" />
              Delete custom event
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Add Event Modal                                                    */
/* ------------------------------------------------------------------ */

function AddEventModal({ onClose, onAdd }: { onClose: () => void; onAdd: (ev: CalendarEvent) => void }) {
  const [name, setName] = useState("");
  const [date, setDate] = useState(TODAY);
  const [time, setTime] = useState("09:00");
  const [type, setType] = useState<EventType>("Economic Data");
  const [impact, setImpact] = useState<Impact>("MEDIUM");
  const [description, setDescription] = useState("");
  const [ticker, setTicker] = useState("");

  const handleSubmit = () => {
    if (!name || !date) return;
    onAdd({
      id: `custom-${Date.now()}`,
      name,
      date,
      time,
      type,
      impact,
      description: description || name,
      ticker: type === "Earnings" ? ticker : undefined,
      custom: true,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-bg-card border border-[#222] rounded-xl w-full max-w-md mx-4 p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <h3 className="font-heading text-lg font-bold text-white">Add Custom Event</h3>
          <button onClick={onClose} className="p-1 rounded hover:bg-white/10 text-text-tertiary hover:text-white transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Event Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Beige Book Release"
              className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white placeholder:text-text-tertiary/50 focus:outline-none focus:border-cyan-500/50"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500/50 [color-scheme:dark]"
              />
            </div>
            <div>
              <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Time (ET)</label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500/50 [color-scheme:dark]"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Type</label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as EventType)}
                className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500/50 [color-scheme:dark]"
              >
                <option value="FOMC">FOMC</option>
                <option value="Economic Data">Economic Data</option>
                <option value="Earnings">Earnings</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Impact</label>
              <select
                value={impact}
                onChange={(e) => setImpact(e.target.value as Impact)}
                className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500/50 [color-scheme:dark]"
              >
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
            </div>
          </div>

          {type === "Earnings" && (
            <div>
              <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Ticker</label>
              <input
                type="text"
                value={ticker}
                onChange={(e) => setTicker(e.target.value.toUpperCase())}
                placeholder="e.g. AAPL"
                className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white placeholder:text-text-tertiary/50 focus:outline-none focus:border-cyan-500/50"
              />
            </div>
          )}

          <div>
            <label className="block text-[10px] text-text-tertiary uppercase tracking-wider mb-1.5">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              placeholder="Optional description..."
              className="w-full bg-white/[0.04] border border-[#222] rounded-lg px-3 py-2 text-sm text-white placeholder:text-text-tertiary/50 focus:outline-none focus:border-cyan-500/50 resize-none"
            />
          </div>

          <button
            onClick={handleSubmit}
            disabled={!name || !date}
            className="w-full py-2.5 rounded-lg bg-cyan-500/20 text-cyan-400 font-semibold text-sm hover:bg-cyan-500/30 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            Add Event
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Main Calendar Page                                                 */
/* ------------------------------------------------------------------ */

export default function CalendarPage() {
  const [viewMode, setViewMode] = useState<"calendar" | "list">("calendar");
  const [typeFilter, setTypeFilter] = useState<EventType | "All">("All");
  const [impactFilter, setImpactFilter] = useState<Impact | "All">("All");
  const [currentMonth, setCurrentMonth] = useState(() => {
    const t = parseDateLocal(TODAY);
    return { year: t.getFullYear(), month: t.getMonth() };
  });
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [customEvents, setCustomEvents] = useState<CalendarEvent[]>([]);
  const [now, setNow] = useState(Date.now());

  // Hydrate custom events from localStorage
  useEffect(() => {
    setCustomEvents(loadCustomEvents());
  }, []);

  // Live ticker
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // All events combined
  const allEvents = useMemo(
    () => [...ALL_BUILTIN_EVENTS, ...customEvents].sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time)),
    [customEvents]
  );

  // Filtered events
  const filteredEvents = useMemo(() => {
    return allEvents.filter((ev) => {
      if (typeFilter !== "All" && ev.type !== typeFilter) return false;
      if (impactFilter !== "All" && ev.impact !== impactFilter) return false;
      return true;
    });
  }, [allEvents, typeFilter, impactFilter]);

  // Events for current month view
  const monthEvents = useMemo(() => {
    const { year, month } = currentMonth;
    const prefix = `${year}-${String(month + 1).padStart(2, "0")}`;
    return filteredEvents.filter((ev) => ev.date.startsWith(prefix));
  }, [filteredEvents, currentMonth]);

  // Build a map of date -> events for the calendar grid
  const eventsByDate = useMemo(() => {
    const map: Record<string, CalendarEvent[]> = {};
    for (const ev of filteredEvents) {
      if (!map[ev.date]) map[ev.date] = [];
      map[ev.date].push(ev);
    }
    return map;
  }, [filteredEvents]);

  // Next upcoming event
  const nextEvent = useMemo(() => {
    return allEvents.find((ev) => ev.date >= TODAY) ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allEvents, now]);

  const daysUntilNext = nextEvent ? daysUntil(nextEvent.date) : null;

  // Month navigation
  const prevMonth = useCallback(() => {
    setCurrentMonth((c) => {
      const m = c.month - 1;
      return m < 0 ? { year: c.year - 1, month: 11 } : { year: c.year, month: m };
    });
  }, []);
  const nextMonth = useCallback(() => {
    setCurrentMonth((c) => {
      const m = c.month + 1;
      return m > 11 ? { year: c.year + 1, month: 0 } : { year: c.year, month: m };
    });
  }, []);
  const goToday = useCallback(() => {
    const t = parseDateLocal(TODAY);
    setCurrentMonth({ year: t.getFullYear(), month: t.getMonth() });
  }, []);

  // Custom event handlers
  const addCustomEvent = useCallback((ev: CalendarEvent) => {
    setCustomEvents((prev) => {
      const next = [...prev, ev];
      saveCustomEvents(next);
      return next;
    });
    setShowAddModal(false);
  }, []);

  const deleteCustomEvent = useCallback((id: string) => {
    setCustomEvents((prev) => {
      const next = prev.filter((e) => e.id !== id);
      saveCustomEvents(next);
      return next;
    });
    setSelectedEvent(null);
  }, []);

  // Calendar grid data
  const { year, month } = currentMonth;
  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfWeek(year, month);
  const calendarCells: (string | null)[] = [];
  for (let i = 0; i < firstDay; i++) calendarCells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    calendarCells.push(`${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  // Pad end to fill last row
  while (calendarCells.length % 7 !== 0) calendarCells.push(null);

  // List view: upcoming events from today onward in current filter
  const listEvents = useMemo(() => {
    return filteredEvents.filter((ev) => {
      const { year: y, month: m } = currentMonth;
      const start = `${y}-${String(m + 1).padStart(2, "0")}-01`;
      const end = `${y}-${String(m + 1).padStart(2, "0")}-${String(getDaysInMonth(y, m)).padStart(2, "0")}`;
      return ev.date >= start && ev.date <= end;
    });
  }, [filteredEvents, currentMonth]);

  const pad = (n: number) => String(n).padStart(2, "0");

  return (
    <div className="min-h-screen bg-bg-primary text-white px-4 sm:px-6 py-8 max-w-[1400px] mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="font-heading text-2xl font-bold flex items-center gap-3">
            <Calendar className="w-6 h-6 text-cyan-400" />
            Economic Calendar
          </h1>
          <p className="text-text-tertiary text-sm mt-1">
            FOMC, employment, inflation, and earnings events
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-text-tertiary" />
            <span className="font-mono text-xs text-text-tertiary">
              {new Date(now).toLocaleTimeString("en-US", { hour12: true, hour: "2-digit", minute: "2-digit", second: "2-digit" })} ET
            </span>
          </div>
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-500/15 text-cyan-400 text-xs font-semibold hover:bg-cyan-500/25 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Event
          </button>
        </div>
      </div>

      {/* Days Until Next Event + Next Event Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-6">
        <Card className="lg:col-span-1">
          <div className="text-text-tertiary text-xs uppercase tracking-wider mb-2 flex items-center gap-2">
            <Zap className="w-3.5 h-3.5 text-red-400" />
            Next Event
          </div>
          {nextEvent ? (
            <>
              <div className="font-mono text-4xl font-bold text-cyan-400 mb-1">
                {daysUntilNext === 0 ? (
                  <span>TODAY</span>
                ) : (
                  <>
                    {daysUntilNext}<span className="text-text-tertiary text-lg ml-1">{daysUntilNext === 1 ? "day" : "days"}</span>
                  </>
                )}
              </div>
              <div className="flex items-center gap-2 mt-2">
                <ImpactBadge impact={nextEvent.impact} />
                <TypeBadge type={nextEvent.type} />
              </div>
              <p className="text-sm font-medium mt-2">{nextEvent.name}</p>
              <p className="text-text-tertiary text-xs mt-1 font-mono">
                {fmtShort(nextEvent.date)} at {nextEvent.time} ET
              </p>
            </>
          ) : (
            <p className="text-text-tertiary text-sm">No upcoming events</p>
          )}
        </Card>

        {/* Today's Events Summary */}
        <Card className="lg:col-span-2">
          <div className="text-text-tertiary text-xs uppercase tracking-wider mb-3 flex items-center gap-2">
            <Target className="w-3.5 h-3.5 text-cyan-400" />
            Today&apos;s Events — {fmtShort(TODAY)}
          </div>
          {(eventsByDate[TODAY] ?? []).length === 0 ? (
            <p className="text-text-tertiary text-sm">No events today</p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {(eventsByDate[TODAY] ?? []).map((ev) => (
                <div
                  key={ev.id}
                  onClick={() => setSelectedEvent(ev)}
                  className={`flex items-center gap-3 px-3 py-2 rounded-lg bg-white/[0.02] border-l-2 ${IMPACT_STYLES[ev.impact].border} cursor-pointer hover:bg-white/[0.04] transition-colors`}
                >
                  <span className="font-mono text-xs text-text-tertiary w-12">{ev.time}</span>
                  <div className={`w-1.5 h-1.5 rounded-full ${TYPE_STYLES[ev.type].dot}`} />
                  <span className="text-sm font-medium flex-1 truncate">{ev.name}</span>
                  {ev.ticker && <span className="text-xs font-bold text-purple-300">{ev.ticker}</span>}
                  <ImpactBadge impact={ev.impact} />
                  {ev.actual ? (
                    <span className="font-mono text-xs text-cyan-400 w-20 text-right truncate">{ev.actual}</span>
                  ) : ev.forecast ? (
                    <span className="font-mono text-xs text-yellow-400/70 w-20 text-right truncate">F: {ev.forecast}</span>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* View Toggle + Filters */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-4">
        {/* View mode toggle */}
        <div className="flex gap-1 bg-bg-card border border-border rounded-lg p-1">
          <button
            onClick={() => setViewMode("calendar")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
              viewMode === "calendar" ? "bg-white/10 text-white" : "text-text-tertiary hover:text-white"
            }`}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            Calendar
          </button>
          <button
            onClick={() => setViewMode("list")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${
              viewMode === "list" ? "bg-white/10 text-white" : "text-text-tertiary hover:text-white"
            }`}
          >
            <List className="w-3.5 h-3.5" />
            List
          </button>
        </div>

        {/* Filters + Month Nav */}
        <div className="flex items-center gap-3 flex-wrap">
          {/* Type filter */}
          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-text-tertiary" />
            {(["All", "FOMC", "Economic Data", "Earnings"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTypeFilter(t)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  typeFilter === t ? "bg-white/10 text-white" : "text-text-tertiary hover:text-white"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
          <div className="w-px h-5 bg-bg-elevated" />
          {/* Impact filter */}
          <div className="flex items-center gap-1.5">
            {(["All", "HIGH", "MEDIUM", "LOW"] as const).map((level) => (
              <button
                key={level}
                onClick={() => setImpactFilter(level)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  impactFilter === level
                    ? level === "All"
                      ? "bg-white/10 text-white"
                      : IMPACT_STYLES[level as Impact].badge
                    : "text-text-tertiary hover:text-white"
                }`}
              >
                {level}
              </button>
            ))}
          </div>
          <div className="w-px h-5 bg-bg-elevated" />
          {/* Month navigation */}
          <div className="flex items-center gap-1">
            <button onClick={prevMonth} className="p-1.5 rounded hover:bg-white/5 text-text-tertiary hover:text-white transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={goToday}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors ${
                currentMonth.year === parseDateLocal(TODAY).getFullYear() && currentMonth.month === parseDateLocal(TODAY).getMonth()
                  ? "bg-cyan-500/15 text-cyan-400"
                  : "text-text-tertiary hover:text-white"
              }`}
            >
              Today
            </button>
            <span className="text-sm font-semibold text-white min-w-[140px] text-center">
              {MONTH_NAMES[month]} {year}
            </span>
            <button onClick={nextMonth} className="p-1.5 rounded hover:bg-white/5 text-text-tertiary hover:text-white transition-colors">
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Calendar View */}
      {viewMode === "calendar" && (
        <Card padding="none" className="overflow-hidden">
          {/* Day headers */}
          <div className="grid grid-cols-7 border-b border-border">
            {DAY_NAMES.map((d) => (
              <div key={d} className="px-2 py-2.5 text-center text-[10px] text-text-tertiary uppercase tracking-wider font-semibold">
                {d}
              </div>
            ))}
          </div>
          {/* Calendar cells */}
          <div className="grid grid-cols-7">
            {calendarCells.map((dateStr, i) => {
              if (!dateStr) {
                return <div key={`empty-${i}`} className="min-h-[100px] bg-white/[0.005] border-b border-r border-border/50" />;
              }
              const isToday = dateStr === TODAY;
              const dayNum = parseInt(dateStr.split("-")[2], 10);
              const dayEvents = eventsByDate[dateStr] ?? [];
              const isPast = dateStr < TODAY;

              return (
                <div
                  key={dateStr}
                  className={`min-h-[100px] border-b border-r border-border/50 p-1.5 transition-colors ${
                    isToday ? "bg-cyan-500/5 ring-1 ring-inset ring-cyan-500/20" : isPast ? "bg-white/[0.005]" : "bg-white/[0.01] hover:bg-white/[0.02]"
                  }`}
                >
                  <div className={`text-xs font-mono mb-1 ${isToday ? "text-cyan-400 font-bold" : isPast ? "text-text-tertiary/50" : "text-text-tertiary"}`}>
                    {dayNum}
                  </div>
                  <div className="space-y-0.5">
                    {dayEvents.slice(0, 3).map((ev) => (
                      <div
                        key={ev.id}
                        onClick={() => setSelectedEvent(ev)}
                        className={`flex items-center gap-1 px-1 py-0.5 rounded cursor-pointer hover:bg-white/[0.06] transition-colors group ${isPast ? "opacity-60" : ""}`}
                      >
                        <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${TYPE_STYLES[ev.type].dot}`} />
                        <span className="text-[9px] text-text-secondary truncate leading-tight group-hover:text-white transition-colors">
                          {ev.ticker ? ev.ticker : ev.name.length > 18 ? ev.name.slice(0, 18) + "..." : ev.name}
                        </span>
                      </div>
                    ))}
                    {dayEvents.length > 3 && (
                      <button
                        onClick={() => {
                          // Clicking the "+N more" opens the first overflow event
                          setSelectedEvent(dayEvents[3]);
                        }}
                        className="text-[9px] text-cyan-400/70 hover:text-cyan-400 pl-1 transition-colors"
                      >
                        +{dayEvents.length - 3} more
                      </button>
                    )}
                  </div>
                  {/* Dot summary row for days with many events */}
                  {dayEvents.length > 0 && (
                    <div className="flex items-center gap-0.5 mt-1">
                      {dayEvents.some((e) => e.type === "FOMC") && <div className="w-1 h-1 rounded-full bg-red-500" />}
                      {dayEvents.some((e) => e.type === "Economic Data") && <div className="w-1 h-1 rounded-full bg-cyan-500" />}
                      {dayEvents.some((e) => e.type === "Earnings") && <div className="w-1 h-1 rounded-full bg-purple-500" />}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {/* List View */}
      {viewMode === "list" && (
        <Card padding="none">
          {/* Table header */}
          <div className="grid grid-cols-[90px_1fr_100px_90px_80px_80px] gap-2 px-4 py-3 border-b border-border text-[10px] text-text-tertiary uppercase tracking-wider font-semibold">
            <span>Date</span>
            <span>Event</span>
            <span>Type</span>
            <span>Impact</span>
            <span className="text-right">Forecast</span>
            <span className="text-right">Actual</span>
          </div>

          {listEvents.length === 0 ? (
            <div className="px-4 py-12 text-center text-text-tertiary text-sm">
              No events match your filters for {MONTH_NAMES[month]} {year}.
            </div>
          ) : (
            <div className="max-h-[600px] overflow-y-auto">
              {listEvents.map((ev) => {
                const isToday = ev.date === TODAY;
                const isPast = ev.date < TODAY;
                const isUpcoming = ev.date > TODAY && daysUntil(ev.date) <= 3;

                return (
                  <div
                    key={ev.id}
                    onClick={() => setSelectedEvent(ev)}
                    className={`grid grid-cols-[90px_1fr_100px_90px_80px_80px] gap-2 px-4 py-2.5 border-b border-border/50 cursor-pointer transition-colors
                      ${isToday ? "bg-cyan-500/5 border-l-2 border-l-cyan-500" : isUpcoming ? "bg-yellow-500/[0.03] border-l-2 border-l-yellow-500/50" : isPast ? "opacity-50 hover:opacity-80" : "hover:bg-white/[0.02]"}
                    `}
                  >
                    <div>
                      <span className={`font-mono text-xs ${isToday ? "text-cyan-400 font-bold" : "text-text-tertiary"}`}>
                        {fmtShort(ev.date)}
                      </span>
                      {isToday && <div className="text-[9px] text-cyan-400 font-semibold">TODAY</div>}
                      {isUpcoming && !isToday && (
                        <div className="text-[9px] text-yellow-400">in {daysUntil(ev.date)}d</div>
                      )}
                    </div>
                    <div className="flex items-center gap-2 min-w-0">
                      <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${TYPE_STYLES[ev.type].dot}`} />
                      <span className="text-sm font-medium truncate">{ev.name}</span>
                      {ev.ticker && <span className="text-xs font-bold text-purple-300 flex-shrink-0">{ev.ticker}</span>}
                      {ev.custom && <span className="text-[9px] text-green-400 flex-shrink-0">CUSTOM</span>}
                    </div>
                    <div><TypeBadge type={ev.type} /></div>
                    <div><ImpactBadge impact={ev.impact} /></div>
                    <span className="font-mono text-xs text-yellow-400/70 text-right truncate">{ev.forecast || "—"}</span>
                    <span className={`font-mono text-xs text-right truncate ${ev.actual ? "text-cyan-400 font-semibold" : "text-text-tertiary/30"}`}>
                      {ev.actual || "—"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {/* Footer legend */}
      <div className="flex flex-wrap items-center gap-4 sm:gap-6 mt-4 text-[10px] text-text-tertiary">
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-red-500" /> FOMC
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-cyan-500" /> Economic Data
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-purple-500" /> Earnings
        </div>
        <div className="w-px h-3 bg-bg-elevated" />
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-red-500 ring-1 ring-red-500/50" /> HIGH
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-yellow-500 ring-1 ring-yellow-500/50" /> MEDIUM
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-2 h-2 rounded-full bg-blue-500 ring-1 ring-blue-500/50" /> LOW
        </div>
        <span className="ml-auto">All times Eastern (ET)</span>
      </div>

      {/* Event Detail Modal */}
      {selectedEvent && (
        <EventDetailModal
          event={selectedEvent}
          onClose={() => setSelectedEvent(null)}
          onDelete={selectedEvent.custom ? () => deleteCustomEvent(selectedEvent.id) : undefined}
        />
      )}

      {/* Add Event Modal */}
      {showAddModal && (
        <AddEventModal
          onClose={() => setShowAddModal(false)}
          onAdd={addCustomEvent}
        />
      )}
    </div>
  );
}
