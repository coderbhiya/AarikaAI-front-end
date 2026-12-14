"use client";

import React, { useEffect, useState } from "react";
import { toast } from "sonner";
import { CreditCard, RefreshCw } from "lucide-react";
import { getPaymentSettings, updatePaymentSettings, type PaymentSettings } from "@/services/adminService";

export default function PaymentGatewaySettings() {
  const [saved, setSaved] = useState<PaymentSettings | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [keyId, setKeyId] = useState("");
  const [keySecret, setKeySecret] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const s = await getPaymentSettings();
      setSaved(s);
      setEnabled(s.enabled);
      setKeyId(s.keyId || "");
      setKeySecret("");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to load payment settings");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const s = await updatePaymentSettings({ enabled, keyId: keyId.trim(), keySecret: keySecret.trim() || undefined });
      setSaved(s);
      setKeySecret("");
      toast.success("Payment settings saved");
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to save payment settings");
    } finally {
      setSaving(false);
    }
  };

  const keyChanged = saved && keyId.trim() !== saved.keyId;
  const typedMode = keyId.startsWith("rzp_live_") ? "live" : keyId.startsWith("rzp_test_") ? "test" : null;

  return (
    <form onSubmit={save} className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-800 uppercase tracking-wider flex items-center gap-2">
            <CreditCard size={16} className="text-slate-500" />
            Payment Gateway (Razorpay)
          </h3>
          <p className="text-xs text-slate-500">Keys used for plan purchases on the website and the mobile app.</p>
        </div>
        {typedMode && (
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-bold uppercase ${
              typedMode === "live" ? "bg-green-100 text-green-700" : "bg-amber-100 text-amber-700"
            }`}
          >
            {typedMode} mode
          </span>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-10 text-sm text-slate-500 gap-2">
          <RefreshCw className="h-4 w-4 animate-spin" /> Loading payment settings...
        </div>
      ) : (
        <div className="px-6 py-4 space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-0.5">
              <h4 className="text-sm font-semibold text-slate-800">Accept payments</h4>
              <p className="text-xs text-slate-500">When off, users see "Payments are temporarily unavailable" at checkout.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none ${
                enabled ? "bg-blue-600" : "bg-slate-200"
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out ${
                  enabled ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Key ID</label>
              <input
                type="text"
                value={keyId}
                onChange={(e) => setKeyId(e.target.value)}
                placeholder="rzp_live_xxxxxxxx"
                autoComplete="off"
                spellCheck={false}
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Key Secret</label>
              <input
                type="password"
                value={keySecret}
                onChange={(e) => setKeySecret(e.target.value)}
                placeholder={saved?.hasSecret && !keyChanged ? `Saved (ends in ${saved.secretLast4}). Leave blank to keep` : "Enter key secret"}
                autoComplete="new-password"
                className="w-full px-3 py-2 border border-slate-200 rounded-lg text-sm font-mono focus:outline-none focus:ring-1 focus:ring-blue-500 focus:border-blue-500"
              />
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Find these in Razorpay Dashboard → Account &amp; Settings → API Keys. New keys are checked with Razorpay before saving.
            {saved?.source === "env" && " Currently using the keys from the server .env file."}
          </p>

          <div className="flex justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={load}
              disabled={saving}
              className="px-4 py-2 border border-slate-200 hover:bg-slate-50 rounded-xl text-sm font-semibold text-slate-600 transition-colors disabled:opacity-50"
            >
              Reset
            </button>
            <button
              type="submit"
              disabled={saving || !keyId.trim()}
              className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-sm font-semibold shadow-sm transition-colors flex items-center gap-1.5 disabled:opacity-50"
            >
              {saving && <RefreshCw size={14} className="animate-spin" />}
              {saving ? "Saving..." : "Save Payment Settings"}
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
