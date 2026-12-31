// Where KAUTION keeps its own data, and the dashboard's port
import { dataFile, own } from '../own.ts';

export const DB = dataFile();
export const PORT = Number(own(process.env, 'PORT') ?? 4747);
