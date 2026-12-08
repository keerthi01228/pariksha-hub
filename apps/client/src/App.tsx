import React, { useState } from "react";

export default function App() {
  const [tab, setTab] = useState<string>("candidate");
  const [candidateId, setCandidateId] = useState("cand-101");
  const [ref, setRef] = useState("ref-999");
  const [examId, setExamId] = useState("exam-1");
  const [sessionId, setSessionId] = useState("session-1");
  const [resData, setResData] = useState<any>(null);
  const [lastEndpoint, setLastEndpoint] = useState<string>("");
  const [err, setErr] = useState("");
  const [showRaw, setShowRaw] = useState(false);

  const callApi = async (url: string, body: any) => {
    setErr(""); setResData(null); setShowRaw(false); setLastEndpoint(url);
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const text = await r.text();
      let d: any;
      try {
        d = text ? JSON.parse(text) : {};
      } catch {
        throw new Error(`Invalid JSON response from server (status ${r.status}): ${text || "Empty response"}`);
      }
      if (!r.ok) {
        throw new Error(d.error || `Server error (status ${r.status})`);
      }
      setResData(d);
    } catch (e: any) {
      if (!navigator.onLine || e.message?.includes("Failed to fetch") || e.message?.includes("NetworkError")) {
        setErr("Unable to connect to the server. Please check whether the backend services are running.");
      } else if (e.message?.includes("Server error")) {
        setErr("The operation could not be completed. Please try again.");
      } else {
        setErr(e.message || "The operation could not be completed. Please try again.");
      }
    }
  };

  const renderReadableResult = () => {
    if (!resData) return null;

    let title = "Operation Successful";
    let message = "The operation completed successfully.";
    const isPayment = lastEndpoint.includes("payments/callbacks");
    const isAllocation = lastEndpoint.includes("allocations/run");
    const isScanningChunk = lastEndpoint.includes("/chunks/");
    const isScanningFinalize = lastEndpoint.includes("/finalize");
    const isKeyPublish = lastEndpoint.includes("/keys");
    const isScoring = lastEndpoint.includes("/score");

    if (isPayment) {
      if (resData.duplicate) {
        title = "Payment Callback Already Processed";
        message = "This payment callback was already processed. No duplicate payment was created.";
      } else {
        title = "Payment Verification Successful";
        message = "Payment verification completed successfully.";
      }
    } else if (isAllocation) {
      title = "Candidate Allocation Successful";
      message = typeof resData.total === "number"
        ? `Candidate allocation completed successfully. Processed ${resData.total} candidate(s).`
        : "Candidate allocation completed successfully.";
    } else if (isScanningChunk) {
      if (resData.status === "FINALIZED") {
        title = "Scanning Session Already Finalized";
        message = "This scanning session is already finalized. No additional chunks can be uploaded.";
      } else if (resData.duplicate) {
        title = "Scan Chunk Already Received";
        message = "This chunk was already received. No duplicate upload was created.";
      } else {
        title = "Scan Chunk Upload Successful";
        message = "Scan chunk uploaded successfully.";
      }
    } else if (isScanningFinalize) {
      if (resData.duplicate) {
        title = "Scanning Session Already Finalized";
        message = "This scanning session was already finalized.";
      } else {
        title = "Scanning Session Finalized";
        message = "Scanning session finalized successfully.";
      }
    } else if (isKeyPublish) {
      if (resData.published === true) {
        title = "Answer Key Published";
        message = "Answer key published successfully.";
      } else {
        title = "Answer Key Publication Status";
        message = "Answer key publication request processed.";
      }
    } else if (isScoring) {
      title = "Candidate Evaluation Successful";
      message = "Candidate evaluation completed successfully.";
    }

    return (
      <div style={{ marginTop: "16px", padding: "16px", background: "#f0fdf4", border: "1px solid #bbf7d0", borderRadius: "6px" }}>
        <h3 style={{ margin: "0 0 6px 0", fontSize: "16px", fontWeight: "bold", color: "#166534" }}>{title}</h3>
        <p style={{ margin: "0 0 12px 0", fontSize: "13px", color: "#15803d" }}>{message}</p>

        <div style={{ background: "#ffffff", border: "1px solid #dcfce7", borderRadius: "4px", padding: "10px 12px" }}>
          <ul style={{ margin: 0, paddingLeft: "20px", fontSize: "13px", lineHeight: "1.8", color: "#1e293b" }}>
            {resData.reference !== undefined && <li><strong>Payment Reference:</strong> {resData.reference}</li>}
            {resData.candidateId !== undefined && <li><strong>Candidate ID:</strong> {resData.candidateId}</li>}
            {resData.status !== undefined && <li><strong>Status:</strong> {resData.status}</li>}
            {resData.total !== undefined && <li><strong>Total Processed:</strong> {resData.total}</li>}
            {Array.isArray(resData.allocations) && resData.allocations.length > 0 && (
              <li><strong>Allocations:</strong> {resData.allocations.map((a: any) => `${a.candidateId} → ${a.centreId || "Unallocated"} (${a.status})`).join(", ")}</li>
            )}
            {resData.chunkIndex !== undefined && <li><strong>Chunk Index:</strong> {resData.chunkIndex}</li>}
            {resData.duplicate !== undefined && <li><strong>Duplicate Status:</strong> {resData.duplicate ? "Yes (Deduplicated)" : "No (New)"}</li>}
            {resData.sessionId !== undefined && <li><strong>Session ID:</strong> {resData.sessionId}</li>}
            {resData.finalized !== undefined && <li><strong>Session Finalized:</strong> {resData.finalized ? "Yes" : "No"}</li>}
            {resData.version !== undefined && <li><strong>Key Version:</strong> {resData.version}</li>}
            {resData.score !== undefined && <li><strong>Calculated Score:</strong> {resData.score}</li>}
            {resData.eventId !== undefined && <li><strong>Event ID:</strong> {resData.eventId}</li>}
            {resData.published !== undefined && <li><strong>Publication Status:</strong> {resData.published === true ? "Published Successfully" : String(resData.published)}</li>}
          </ul>
        </div>

        <div style={{ marginTop: "12px" }}>
          <button onClick={() => setShowRaw(!showRaw)} style={{ background: "none", border: "none", color: "#2563eb", cursor: "pointer", fontSize: "13px", fontWeight: 500, textDecoration: "underline", padding: 0 }}>
            {showRaw ? "Hide Technical Response" : "View Technical Response"}
          </button>
          {showRaw && (
            <pre className="bg-slate-900 text-emerald-400 p-4 rounded text-xs overflow-x-auto mt-2" style={{ maxHeight: "250px" }}>
              {JSON.stringify(resData, null, 2)}
            </pre>
          )}
        </div>
      </div>
    );
  };


  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans">
      <header className="bg-slate-900 text-white p-4 font-bold text-lg flex justify-between items-center">
        <span>ParikshaHub Operations Portal</span>
        <span className="text-xs bg-indigo-600 px-2 py-1 rounded">Vite Frontend (Port 5173)</span>
      </header>
      <nav className="bg-white border-b px-4 flex space-x-6">
        {["candidate", "payments", "allocation", "scanning", "evaluation"].map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`py-3 text-sm font-medium border-b-2 ${tab === t ? "border-indigo-600 text-indigo-600" : "border-transparent text-slate-500"}`}>
            {t.toUpperCase()}
          </button>
        ))}
      </nav>
      <main className="max-w-4xl mx-auto p-6 w-full space-y-4">
        {tab === "candidate" && (
          <div className="bg-white p-6 rounded shadow space-y-3">
            <h2 className="font-bold text-slate-800">Candidate Journey & Payments</h2>
            <div className="flex space-x-2">
              <input value={candidateId} onChange={(e) => setCandidateId(e.target.value)} className="border p-2 rounded text-sm" placeholder="Candidate ID" />
              <input value={ref} onChange={(e) => setRef(e.target.value)} className="border p-2 rounded text-sm" placeholder="Payment Ref" />
              <button onClick={() => callApi("/api/candidate/payments/callbacks", { reference: ref, status: "SUCCESS", candidateId, amountMinor: 50000 })} className="bg-indigo-600 text-white px-4 py-2 rounded text-sm">Verify Payment</button>
            </div>
          </div>
        )}
        {tab === "payments" && (
          <div className="bg-white p-6 rounded shadow space-y-3">
            <h2 className="font-bold text-slate-800">Scenario 1: Duplicate Payment Callbacks</h2>
            <button onClick={() => callApi("/api/candidate/payments/callbacks", { reference: ref, status: "SUCCESS", candidateId: "c-1", amountMinor: 10000 })} className="bg-indigo-600 text-white px-4 py-2 rounded text-sm">Send Webhook Callback</button>
          </div>
        )}
        {tab === "allocation" && (
          <div className="bg-white p-6 rounded shadow space-y-3">
            <h2 className="font-bold text-slate-800">Scenario 2: Deterministic Allocation</h2>
            <button onClick={() => callApi("/api/candidate/allocations/run", { candidates: [{ candidateId: "c1", score: 95, appliedAt: "2026-01-01T10:00:00Z", preferences: ["centre-A"] }], centres: [{ centreId: "centre-A", capacity: 1 }] })} className="bg-indigo-600 text-white px-4 py-2 rounded text-sm">Run Allocation</button>
          </div>
        )}
        {tab === "scanning" && (
          <div className="bg-white p-6 rounded shadow space-y-3">
            <h2 className="font-bold text-slate-800">Scenario 7: Resumable Scanning Uploads</h2>
            <div className="flex space-x-2 items-center">
              <input value={sessionId} onChange={(e) => setSessionId(e.target.value)} className="border p-2 rounded text-sm" placeholder="Session ID" />
              <button onClick={() => callApi(`/api/examops/scans/sessions/${sessionId}/chunks/0`, { content: "OMR Data", size: 8, contentHash: "hash-1" })} className="bg-indigo-600 text-white px-4 py-2 rounded text-sm">Upload Chunk 0</button>
              <button onClick={() => callApi(`/api/examops/scans/sessions/${sessionId}/finalize`, { totalChunks: 1 })} className="bg-emerald-600 text-white px-4 py-2 rounded text-sm">Finalize Session</button>
            </div>
          </div>
        )}
        {tab === "evaluation" && (
          <div className="bg-white rounded-lg shadow p-6 space-y-3">
            <h2 className="font-bold text-slate-800">Scenario 10: Revised-Key Re-scoring</h2>
            <div className="flex space-x-2 items-center">
              <input value={examId} onChange={(e) => setExamId(e.target.value)} className="border p-2 rounded text-sm" placeholder="Exam ID" />
              <button onClick={() => callApi(`/api/evaluation/exams/${examId}/keys`, { version: 1, answers: { q1: "A" } })} className="bg-indigo-600 text-white px-4 py-2 rounded text-sm">Publish Key v1</button>
              <button onClick={() => callApi(`/api/evaluation/exams/${examId}/score`, { candidateId: "cand-1", responses: { q1: "A" }, keyVersion: 1 })} className="bg-emerald-600 text-white px-4 py-2 rounded text-sm">Score Submission</button>
            </div>
          </div>
        )}
        {err && <div className="p-3 bg-red-50 text-red-700 rounded text-xs border border-red-200">Error: {err}</div>}
        {resData && <pre className="bg-slate-900 text-emerald-400 p-4 rounded text-xs overflow-x-auto">{JSON.stringify(resData, null, 2)}</pre>}
      </main>
    </div>
  );
}


