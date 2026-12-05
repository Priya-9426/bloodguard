import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Droplet,
  Building2,
  Phone,
  ShieldCheck,
  Loader2,
  ArrowRight,
} from "lucide-react";
import {
  confirmTokenResponse,
  getTokenInfo,
  TokenConfirmResponse,
  TokenInfoResponse,
} from "../utils/api";
import { useBloodGuard } from "../context/BloodGuardContext";

interface TokenResponsePageProps {
  token: string;
  action: "accept" | "reject";
  onDone: () => void;
}

export const TokenResponsePage: React.FC<TokenResponsePageProps> = ({
  token,
  action,
  onDone,
}) => {
  const { setActiveTab, refreshRequests } = useBloodGuard();
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [info, setInfo] = useState<TokenInfoResponse | null>(null);
  const [result, setResult] = useState<TokenConfirmResponse | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    getTokenInfo(token, action)
      .then((data) => {
        if (active) setInfo(data);
      })
      .catch(() => {
        if (active) {
          setInfo({
            valid: false,
            code: "network_error",
            action,
            title: "Connection Error",
            message: "Could not reach BloodGuard server. Please try again.",
            requestSummary: null,
          });
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [token, action]);

  const handleConfirm = async () => {
    setSubmitting(true);
    try {
      const res = await confirmTokenResponse(token, action);
      setResult(res);
      refreshRequests().catch(() => {});
    } catch {
      setResult({
        success: false,
        code: "network_error",
        action,
        title: "Submission Error",
        message: "Could not submit your response. Please try again.",
        requestSummary: info?.requestSummary || null,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const navigateHome = (tab: "landing" | "login") => {
    window.history.replaceState({}, "", "/");
    setActiveTab(tab);
    onDone();
  };

  const summary = result?.requestSummary || info?.requestSummary;
  const isAccept = action === "accept";

  return (
    <div className="min-h-[75vh] flex items-center justify-center p-4 animate-fade-in">
      <div className="w-full max-w-lg bg-white rounded-3xl border border-slate-200 shadow-xl p-6 sm:p-8 space-y-6">
        {loading ? (
          <div className="py-12 text-center space-y-3">
            <Loader2 className="w-10 h-10 text-red-600 animate-spin mx-auto" />
            <p className="text-sm font-semibold text-slate-600">
              Verifying secure donor response link...
            </p>
          </div>
        ) : result ? (
          <div className="space-y-5 text-center">
            <div className="flex justify-center">
              {result.success ? (
                <div className="w-16 h-16 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center">
                  <CheckCircle2 className="w-9 h-9" />
                </div>
              ) : (
                <div className="w-16 h-16 rounded-2xl bg-amber-100 text-amber-600 flex items-center justify-center">
                  <AlertTriangle className="w-9 h-9" />
                </div>
              )}
            </div>

            <div className="space-y-2">
              <h1 className="text-xl font-extrabold text-slate-900">
                {result.title}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                {result.message}
              </p>
            </div>

            {summary && (
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-left text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-bold text-slate-800">
                    {summary.requestNumber}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-red-100 text-red-700 font-extrabold">
                    {summary.bloodGroup} • {summary.unitsRequired} unit
                    {summary.unitsRequired > 1 ? "s" : ""}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-slate-700">
                  <Building2 className="w-4 h-4 text-slate-400 shrink-0" />
                  <span>
                    {summary.hospitalName}, {summary.city}
                  </span>
                </div>
                {result.success && isAccept && summary.contactPhone && (
                  <div className="flex items-center gap-2 text-emerald-700 font-bold pt-1">
                    <Phone className="w-4 h-4 shrink-0" />
                    <span>Patient Contact: {summary.contactPhone}</span>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
              <button
                onClick={() => navigateHome("login")}
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"
              >
                <span>Sign In to BloodGuard</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                onClick={() => navigateHome("landing")}
                className="py-2.5 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs"
              >
                BloodGuard Home
              </button>
            </div>
          </div>
        ) : info?.valid && summary ? (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div
                className={`w-12 h-12 rounded-2xl flex items-center justify-center shrink-0 ${
                  isAccept
                    ? "bg-emerald-100 text-emerald-700"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                <Droplet className="w-6 h-6" />
              </div>
              <div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Verified Donor Confirmation
                </span>
                <h1 className="text-lg font-extrabold text-slate-900">
                  {isAccept
                    ? "Confirm Emergency Blood Donation"
                    : "Confirm Unable to Donate"}
                </h1>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              Hello <strong>{summary.donorName}</strong>
              {summary.donorPublicId ? ` (${summary.donorPublicId})` : ""},{" "}
              {isAccept
                ? "please confirm below to accept this emergency blood request. The first eligible donor to confirm is connected immediately."
                : "confirm below if you are unable to donate for this request. The alert will remain open for other eligible donors."}
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <span className="font-mono font-bold text-slate-800">
                  Request: {summary.requestNumber}
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-red-100 text-red-700 font-extrabold">
                  {summary.bloodGroup} • {summary.unitsRequired} unit
                  {summary.unitsRequired > 1 ? "s" : ""}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>Hospital</span>
                <span className="font-semibold text-slate-900 text-right">
                  {summary.hospitalName}, {summary.city}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>Urgency</span>
                <span className="font-bold text-red-600">
                  {summary.urgency}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px] text-slate-500 bg-slate-50 rounded-xl px-3 py-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                Action is only recorded after you click confirm (protects
                against SMS link-scanner previews).
              </span>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                onClick={handleConfirm}
                disabled={submitting}
                className={`flex-1 py-3 px-4 rounded-xl text-white font-bold text-sm shadow-sm flex items-center justify-center gap-2 transition-colors ${
                  isAccept
                    ? "bg-emerald-600 hover:bg-emerald-700"
                    : "bg-slate-700 hover:bg-slate-800"
                }`}
              >
                {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>
                  {submitting
                    ? "Processing..."
                    : isAccept
                      ? "Confirm Acceptance"
                      : "Confirm Unable to Donate"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => navigateHome("landing")}
                disabled={submitting}
                className="py-3 px-4 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-5 text-center">
            <div className="w-16 h-16 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <XCircle className="w-9 h-9" />
            </div>
            <div className="space-y-2">
              <h1 className="text-xl font-extrabold text-slate-900">
                {info?.title || "Link Unavailable"}
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed">
                {info?.message || "This response link is no longer valid."}
              </p>
            </div>
            <button
              onClick={() => navigateHome("landing")}
              className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs"
            >
              Open BloodGuard Website
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
