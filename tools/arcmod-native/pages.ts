import { createPages as create, type Pages, type PagesOptions } from "../arcmod-pages";
import { parts } from "./parts";

export const createPages = (options: PagesOptions): Pages => create(options, parts);
// Tests build a program with stand-in-pages.ts in place of this file. Only that one takes a folder of the test's.
export const testing: boolean = false;
