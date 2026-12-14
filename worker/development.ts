import { DurableObject } from 'cloudflare:workers';
import type { DevCall } from '../src/data/development';
import { memorySource } from '../src/data/memory';
import type { WorkerEnv } from './environment';
import { executeMcpTool, type ToolName } from './mcp/tools';

export class DevelopmentLedger extends DurableObject<WorkerEnv> {
  private readonly source = memorySource();

  // Use JSON on the RPC boundary so Decimal values and nested records do not require custom RPC classes.
  async tool(name: ToolName, args: string) {
    try {
      return JSON.stringify({ value: await executeMcpTool(this.source, name, JSON.parse(args)) });
    } catch (error) {
      return JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  async browser(request: Request) {
    try {
      return Response.json({ value: await this.apply(await request.json<DevCall>()) });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
    }
  }

  private apply(command: DevCall) {
    switch (command.method) {
      case 'read': return this.source.read();
      case 'readAudit': return this.source.readAudit();
      case 'revertMcp': return this.source.revertMcp(...command.args);
      case 'commitImport': return this.source.commitImport(...command.args);
      case 'revertImport': return this.source.revertImport(...command.args);
      case 'saveFixedCost': return this.source.saveFixedCost(...command.args);
      case 'initializeFixedCostMonths': return this.source.initializeFixedCostMonths(...command.args);
      case 'saveFixedCostMonth': return this.source.saveFixedCostMonth(...command.args);
      case 'saveSettings': return this.source.saveSettings(...command.args);
      case 'saveAccount': return this.source.saveAccount(...command.args);
      case 'saveCategory': return this.source.saveCategory(...command.args);
      case 'add': return this.source.add(...command.args);
      case 'undo': return this.source.undo(...command.args);
      case 'update': return this.source.update(...command.args);
      case 'updateMany': return this.source.updateMany(...command.args);
      case 'split': return this.source.split(...command.args);
      case 'remove': return this.source.remove(...command.args);
      default: throw new Error('未知操作');
    }
  }
}
