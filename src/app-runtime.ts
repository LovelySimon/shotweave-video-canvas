import { createContext, useContext } from 'react';
import { standaloneApi } from './api';

export const ApiContext = createContext(standaloneApi);
export function useApi() { return useContext(ApiContext); }
