import { readFileSync } from "node:fs";
import { useState } from "react";
export { hook } from "../client/hook";
export const impure = [readFileSync, useState];
