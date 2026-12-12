import React from 'react';
import { Loader2, FolderSearch } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { scanProgressLabel, useLocalScanner } from '@/hooks/useLocalScanner';

interface LocalScanButtonProps {
  onScanComplete?: () => void;
}

const LocalScanButton = ({ onScanComplete }: LocalScanButtonProps) => {
  const { isScanning, scanLocalFiles, scanProgress } = useLocalScanner(onScanComplete);

  return (
    <Button 
      onClick={scanLocalFiles}
      disabled={isScanning}
      className="bg-blue-600 hover:bg-blue-700 text-white font-bold px-6 py-2 transition-colors shadow-lg"
    >
      {isScanning ? (
        <>
          <Loader2 className="w-4 h-4 mr-2 animate-spin" />
          {scanProgressLabel(scanProgress)}
        </>
      ) : (
        <>
          <FolderSearch className="w-4 h-4 mr-2" />
          Scan Local Files
        </>
      )}
    </Button>
  );
};

export default LocalScanButton;