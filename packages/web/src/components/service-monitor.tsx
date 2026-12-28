"use client";

import { useEffect, useState } from "react";
import { Activity, Database, Server } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ListRow } from "@/components/list-row";
import { cn } from "@/lib/utils";
import { getApiBaseUrl } from "@/lib/api";

interface ServiceStatus {
  name: string;
  icon: React.ComponentType<{ className?: string }>;
  status: "online" | "offline" | "checking";
  latency: number | null;
  lastCheck: Date | null;
}

async function pingService(
  url: string,
  timeout = 5000
): Promise<{ ok: boolean; latency: number }> {
  const start = performance.now();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeout);

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timeoutId);
    const latency = Math.round(performance.now() - start);
    return { ok: response.ok, latency };
  } catch {
    clearTimeout(timeoutId);
    const latency = Math.round(performance.now() - start);
    return { ok: false, latency };
  }
}

const INITIAL_SERVICES: ServiceStatus[] = [
  { name: "API Backend", icon: Server, status: "checking", latency: null, lastCheck: null },
  { name: "SurrealDB", icon: Database, status: "checking", latency: null, lastCheck: null },
];

export function ServiceMonitor() {
  const [services, setServices] = useState<ServiceStatus[]>(INITIAL_SERVICES);

  useEffect(() => {
    let cancelled = false;

    const checkServices = async () => {
      const apiUrl = getApiBaseUrl();

      // Single health check — derive all service statuses from one call
      const apiResult = await pingService(`${apiUrl}/health`);
      let dbOk = false;

      if (apiResult.ok) {
        try {
          const res = await fetch(`${apiUrl}/health`, { cache: "no-store" });
          if (res.ok) {
            const data = await res.json();
            // API health endpoint validates all backend connections
            dbOk = data.status === "healthy";
          }
        } catch {
          // API responded but health parse failed
        }
      }

      if (cancelled) return;

      const now = new Date();
      setServices([
        {
          name: "API Backend",
          icon: Server,
          status: apiResult.ok ? "online" : "offline",
          latency: apiResult.latency,
          lastCheck: now,
        },
        {
          name: "SurrealDB",
          icon: Database,
          status: dbOk ? "online" : "offline",
          latency: apiResult.ok ? apiResult.latency : null,
          lastCheck: now,
        },
      ]);
    };

    void checkServices();
    const interval = setInterval(() => {
      void checkServices();
    }, 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Activity className="h-4 w-4 text-muted-foreground" />
          Service Status
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1">
        {services.map((service) => (
          <ListRow
            key={service.name}
            leading={
              <span
                className={cn(
                  "block h-2 w-2 rounded-full",
                  service.status === "online" && "bg-memory-semantic",
                  service.status === "offline" && "bg-destructive",
                  service.status === "checking" && "bg-memory-working animate-pulse"
                )}
              />
            }
            title={
              <span className="flex items-center gap-2">
                <service.icon className="h-4 w-4 text-muted-foreground" />
                {service.name}
              </span>
            }
            trailing={
              <>
                {service.latency !== null && (
                  <span
                    className={cn(
                      "text-xs font-mono",
                      service.latency < 100 && "text-memory-semantic",
                      service.latency >= 100 && service.latency < 500 && "text-memory-working",
                      service.latency >= 500 && "text-destructive"
                    )}
                  >
                    {service.latency}ms
                  </span>
                )}
                {service.status === "checking" && (
                  <span className="text-xs text-muted-foreground">Checking...</span>
                )}
              </>
            }
          />
        ))}
        <p className="text-xs text-muted-foreground text-center pt-2">
          Auto-refresh every 30s
        </p>
      </CardContent>
    </Card>
  );
}
