import type { ModelSelection } from "@zcode/provider";
import type {
  OffPeakCodingPlanSupport,
  OffPeakTakeNumberAvailability,
  OffPeakTaskCreateResult,
  ZCodeOffPeakTask,
  ZCodeOffPeakTaskCreateParams,
} from "@zcode/shared";
import type { ServiceLogger } from "../logger/serviceLogger.js";
import type { IOffPeakTaskService, OffPeakUpdateTaskParams } from "./offPeakTask.js";
import { OffPeakResidentExecutions } from "./offPeakResidentExecutions.js";

export interface OffPeakTaskServiceDeps {
  logger?: ServiceLogger;
  onDispose?: () => void;
}

const OFF_PEAK_DISABLED_RESULT: OffPeakTaskCreateResult = {
  ok: false,
  failureStage: "client_validation",
  errorCategory: "client_validation",
  errorCode: "offpeak_disabled",
  providerName: "",
};

/** Locally disabled idle-time task service: no background sync, no outbound requests, and no task mutations. */
export class OffPeakTaskService implements IOffPeakTaskService {
  readonly residentExecutions: OffPeakResidentExecutions;

  constructor(private readonly deps: OffPeakTaskServiceDeps = {}) {
    this.residentExecutions = new OffPeakResidentExecutions({
      renew: async () => {},
      takeover: async () => {},
      release: async () => {},
    });
  }

  async getCodingPlanSupport(): Promise<OffPeakCodingPlanSupport> {
    return { supported: false, reason: "connection_unavailable" };
  }

  async validateDispatchModelSelection(_selection: ModelSelection): Promise<boolean> {
    return false;
  }

  async getTakeNumberAvailability(): Promise<OffPeakTakeNumberAvailability> {
    return { canTakeNumber: false };
  }

  async createTask(_params: ZCodeOffPeakTaskCreateParams): Promise<OffPeakTaskCreateResult> {
    return OFF_PEAK_DISABLED_RESULT;
  }

  async cancelTask(_offPeakTaskId: string): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  async pauseTask(_offPeakTaskId: string): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  async continueTask(_offPeakTaskId: string): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  async deleteTask(_offPeakTaskId: string): Promise<void> {
    return;
  }

  async deleteHistory(_offPeakTaskId: string): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  async updateTask(
    _offPeakTaskId: string,
    _params: OffPeakUpdateTaskParams,
  ): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  async list(): Promise<ZCodeOffPeakTask[]> {
    return [];
  }

  async get(_offPeakTaskId: string): Promise<ZCodeOffPeakTask | null> {
    return null;
  }

  disposeAll(): void {
    this.residentExecutions.dispose();
    try {
      this.deps.onDispose?.();
    } catch (error) {
      this.deps.logger?.warn("off-peak onDispose cleanup failed:", error);
    }
  }
}
