import { Hono } from "hono";
import { useState } from "react";
import { implement } from "@orpc/server";
export { service } from "../../modules/lists/server/service";
export { screen } from "../../../../mobile/src/modules/lists/screens/list";
export const edge = [Hono, useState, implement];
